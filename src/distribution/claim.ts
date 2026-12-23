/**
 * The claim bundle of a finalized Reality.eth question: `claimWinnings` with the question's answer
 * history.
 *
 * `claimWinnings` walks the history from the newest answer back, checking each entry against the
 * question's stored history hash, and credits the bonds and bounty to the winners' oracle balances.
 * Anyone can call it for any winner. The bundle does not `withdraw`: the oracle spends a balance
 * before pulling tokens for the next bond, so keeping it there saves gas. The calls follow
 * `RealityETH_ERC20-3.0.sol` of `RealityETH`.
 */

import debug from "debug";
import {
	type Address,
	type Client,
	encodeFunctionData,
	encodePacked,
	type Hex,
	keccak256,
	zeroHash,
} from "viem";
import { getBlock, getBlockNumber, getContractEvents, readContract } from "viem/actions";
import { REALITY_ETH_ERC20_ABI } from "../abi.js";
import { type Backoff, backoff } from "../utils/backoff.js";
import { blockAtTimestamp, TimestampAfterLatestBlockError } from "../utils/blocks.js";
import { type TransactionBundle, transactionBundle } from "../utils/bundle.js";
import { maxBigInt, minBigInt } from "../utils/math.js";

/** One `LogNewAnswer` of a question, in the order the oracle recorded them. */
export type Answer = {
	answer: Hex;
	/** The question's history hash after this answer. */
	historyHash: Hex;
	user: Address;
	bond: bigint;
	isCommitment: boolean;
};

/** The state of a question that its claim is built from, read at one block. */
export type QuestionClaim = {
	blockNumber: bigint;
	questionId: Hex;
	finalized: boolean;
	finalizeTimestamp: bigint;
	/** The history hash still to be claimed; zero once the question is fully claimed. */
	historyHash: Hex;
	/** Every answer, oldest first. */
	answers: Answer[];
	/** The oracle balance of every answerer. */
	balances: Record<Address, bigint>;
};

/** The arguments of `claimWinnings`, newest answer first. */
export type ClaimArguments = {
	historyHashes: Hex[];
	addrs: Address[];
	bonds: bigint[];
	answers: Hex[];
};

/**
 * The history hash after `answer`, given the history hash before it, as the oracle computes it.
 */
const nextHistoryHash = (previous: Hex, answer: Answer): Hex =>
	keccak256(
		encodePacked(
			["bytes32", "bytes32", "uint256", "address", "bool"],
			[previous, answer.answer, answer.bond, answer.user, answer.isCommitment],
		),
	);

/**
 * Reads a question's claim state and every answer from the oracle at `blockNumber`, or at the
 * latest block if it is unset.
 *
 * The answers are found without scanning the chain from genesis, which public RPC nodes refuse
 * and which would take far too many requests. Every answer sets the question's finalization to
 * its own time plus the question's timeout, and the arbitrator's answer sets it to its own time,
 * so the newest answer is at or before the finalization time and less than a timeout before it.
 * Each answer also had to come before the previous one finalized, so it is less than a timeout
 * after it. The `LogNewAnswer` logs are therefore requested backwards from the block at the
 * finalization time, in ranges of at most `blockPageSize` blocks, until the oldest answer found
 * hashes from the empty history: that is the first answer, so the history is complete. It throws
 * if the scan goes a full timeout past the oldest answer found without reaching the first one,
 * because the logs are then incomplete.
 */
export const questionClaim = async (
	client: Client,
	{
		oracle,
		questionId,
		blockNumber,
		blockPageSize,
	}: { oracle: Address; questionId: Hex; blockNumber?: bigint; blockPageSize: bigint },
	options: { withBackoff?: Backoff } = {},
): Promise<QuestionClaim> => {
	if (blockPageSize < 1n) {
		throw new Error(`block page size must be positive, got ${blockPageSize}`);
	}
	const withBackoff = options.withBackoff ?? backoff({ debug: debug("safenet:claim") });
	const block = blockNumber ?? (await withBackoff(() => getBlockNumber(client, { cacheTime: 0 })));
	const at = { address: oracle, abi: REALITY_ETH_ERC20_ABI, args: [questionId] as const };
	const [finalized, finalizeTimestamp, timeout, historyHash] = await Promise.all([
		withBackoff(() =>
			readContract(client, { ...at, functionName: "isFinalized", blockNumber: block }),
		),
		withBackoff(() =>
			readContract(client, { ...at, functionName: "getFinalizeTS", blockNumber: block }),
		),
		withBackoff(() =>
			readContract(client, { ...at, functionName: "getTimeout", blockNumber: block }),
		),
		withBackoff(() =>
			readContract(client, { ...at, functionName: "getHistoryHash", blockNumber: block }),
		),
	]);
	const answers = await answerHistory(
		client,
		{
			oracle,
			questionId,
			blockNumber: block,
			blockPageSize,
			finalizeTimestamp: BigInt(finalizeTimestamp),
			timeout: BigInt(timeout),
		},
		withBackoff,
	);
	const users = [...new Set(answers.map(({ user }) => user))];
	const balances = await Promise.all(
		users.map((user) =>
			withBackoff(() =>
				readContract(client, {
					address: oracle,
					abi: REALITY_ETH_ERC20_ABI,
					functionName: "balanceOf",
					args: [user],
					blockNumber: block,
				}),
			),
		),
	);
	return {
		blockNumber: block,
		questionId,
		finalized,
		finalizeTimestamp: BigInt(finalizeTimestamp),
		historyHash,
		answers,
		balances: Object.fromEntries(users.map((user, i) => [user, balances[i]])),
	};
};

/**
 * Every answer to a question, oldest first, found as `questionClaim` describes. A question with no
 * finalization time has no answers, and none are requested.
 */
const answerHistory = async (
	client: Client,
	{
		oracle,
		questionId,
		blockNumber,
		blockPageSize,
		finalizeTimestamp,
		timeout,
	}: {
		oracle: Address;
		questionId: Hex;
		blockNumber: bigint;
		blockPageSize: bigint;
		finalizeTimestamp: bigint;
		timeout: bigint;
	},
	withBackoff: Backoff,
): Promise<Answer[]> => {
	if (finalizeTimestamp === 0n) {
		return [];
	}

	// The last block at or before the finalization time, or the snapshot block while the question
	// is still open. `blockAtTimestamp` reads the latest block, which may be past the snapshot.
	let upper = blockNumber;
	try {
		const atFinalization = await blockAtTimestamp(
			client,
			{ timestamp: finalizeTimestamp },
			withBackoff,
		);
		if (atFinalization !== null) {
			upper = minBigInt(atFinalization.number, blockNumber);
		}
	} catch (err) {
		if (!(err instanceof TimestampAfterLatestBlockError)) {
			throw err;
		}
	}

	const answers: (Answer & { timestamp: bigint })[] = [];
	let toBlock = upper;
	while (true) {
		const fromBlock = maxBigInt(toBlock - blockPageSize + 1n, 0n);
		const logs = await withBackoff(() =>
			getContractEvents(client, {
				address: oracle,
				abi: REALITY_ETH_ERC20_ABI,
				eventName: "LogNewAnswer",
				args: { question_id: questionId },
				fromBlock,
				toBlock,
				strict: true,
			}),
		);
		answers.unshift(
			...logs.map(({ args }) => ({
				answer: args.answer,
				historyHash: args.history_hash,
				user: args.user,
				bond: args.bond,
				isCommitment: args.is_commitment,
				timestamp: args.ts,
			})),
		);

		const [oldest] = answers;
		if (oldest !== undefined && nextHistoryHash(zeroHash, oldest) === oldest.historyHash) {
			return answers.map(({ timestamp: _, ...answer }) => answer);
		}

		// The answer before the oldest one found, or the newest answer if none was found yet, came
		// less than a timeout before it. Once this page starts that far back, it would have been
		// found.
		const { timestamp } = await withBackoff(() => getBlock(client, { blockNumber: fromBlock }));
		if (fromBlock === 0n || timestamp <= (oldest?.timestamp ?? finalizeTimestamp) - timeout) {
			throw new Error(
				`answer history of question ${questionId} is incomplete: no answer before ` +
					`${oldest === undefined ? "its finalization" : `history hash ${oldest.historyHash}`} ` +
					`from block ${fromBlock}`,
			);
		}
		toBlock = fromBlock - 1n;
	}
};

/**
 * The `claimWinnings` arguments for the answers not claimed yet, newest first.
 *
 * Every answer's history hash is recomputed from the one before it, so the arguments are exactly
 * what the oracle verifies. After a partial claim the stored history hash is that of an older
 * answer, and only the answers up to it are claimed.
 *
 * It throws if the question is not finalized, is already claimed, has a commitment (which needs a
 * reveal first) or has a history that does not hash to the stored history hash.
 */
export const claimArguments = (claim: QuestionClaim): ClaimArguments => {
	const { questionId } = claim;
	if (!claim.finalized) {
		throw new Error(`question ${questionId} is not finalized`);
	}
	if (claim.historyHash === zeroHash) {
		throw new Error(`question ${questionId} is already claimed`);
	}
	let previous: Hex = zeroHash;
	const entries: (Answer & { previousHash: Hex })[] = [];
	for (const answer of claim.answers) {
		if (answer.isCommitment) {
			throw new Error(`question ${questionId} has a commitment by ${answer.user}`);
		}
		const hash = keccak256(
			encodePacked(
				["bytes32", "bytes32", "uint256", "address", "bool"],
				[previous, answer.answer, answer.bond, answer.user, false],
			),
		);
		if (hash !== answer.historyHash) {
			throw new Error(`answer history of question ${questionId} does not hash to ${hash}`);
		}
		entries.push({ ...answer, previousHash: previous });
		previous = hash;
		if (hash === claim.historyHash) break;
	}
	if (previous !== claim.historyHash) {
		throw new Error(
			`answer history of question ${questionId} does not reach history hash ${claim.historyHash}`,
		);
	}
	entries.reverse();
	return {
		historyHashes: entries.map(({ previousHash }) => previousHash),
		addrs: entries.map(({ user }) => user),
		bonds: entries.map(({ bond }) => bond),
		answers: entries.map(({ answer }) => answer),
	};
};

/**
 * `claim.json`: `claimWinnings` for the answers not claimed yet. It is created at the question's
 * finalization, in milliseconds since the Unix epoch, so that it does not depend on when it was
 * built.
 *
 * It returns the bundle together with the `claimArguments` it encodes, so that callers can use
 * both without being able to pair a claim with arguments derived from another.
 */
export const claimBundle = (
	oracle: Address,
	claim: QuestionClaim,
): [TransactionBundle, ClaimArguments] => {
	const args = claimArguments(claim);
	const { historyHashes, addrs, bonds, answers } = args;
	const bundle = transactionBundle(
		[
			{
				to: oracle,
				data: encodeFunctionData({
					abi: REALITY_ETH_ERC20_ABI,
					functionName: "claimWinnings",
					args: [claim.questionId, historyHashes, addrs, bonds, answers],
				}),
			},
		],
		Number(claim.finalizeTimestamp) * 1000,
	);
	return [bundle, args];
};
