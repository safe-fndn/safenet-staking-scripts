import {
	type Address,
	createClient,
	custom,
	decodeFunctionData,
	encodeAbiParameters,
	encodeEventTopics,
	encodeFunctionResult,
	type Hex,
	toHex,
	zeroHash,
} from "viem";
import { describe, expect, it } from "vitest";
import { REALITY_ETH_ERC20_ABI } from "../abi.js";
import { backoff } from "../utils/backoff.js";
import {
	type Answer,
	claimArguments,
	claimBundle,
	type QuestionClaim,
	questionClaim,
} from "./claim.js";

// The answers to the period 2 question on mainnet, oldest first. Its winnings were claimed in
// 0x2340cc0ce358ad3553e2917613de5181adb7b0b5652562f64e679aa73108d503 with the same arguments.
const ORACLE: Address = "0xdd34D37ABD603658b039BB46f25769E21e252A43";
const QUESTION_ID: Hex = "0x5dfb13c6d3361dad3b5ebc83e452d8f57a403ab4bcef38e3ad86ed66e45d87b1";
const PROPOSER: Address = "0x22835ECa2d767C4D214472483484efd095b8889d";
const CHALLENGER: Address = "0x46c403e3DcAF219D9D4De167cCc4e0dd8E81Eb72";
const YES: Hex = `0x${"0".repeat(63)}1`;
const NO: Hex = zeroHash;
const SAFE = 10n ** 18n;
const H1: Hex = "0x0ae9aa764abe6d768ea15e41633ce0b1e9f5e0ad0a187a51a9a7eb35b744fda8";
const H2: Hex = "0x253bebd84ce7fda704437b8384d5a00bd7fdb861f5352bde4d4855dbc345366e";
const H3: Hex = "0xf1ef00c32eb0fe993b18edffd40d375b493b25d974a499fc9967881655d8fc48";
const FINALIZE_TIMESTAMP = 1794572867n;

const ANSWERS: Answer[] = [
	{ answer: YES, historyHash: H1, user: PROPOSER, bond: 10000n * SAFE, isCommitment: false },
	{ answer: NO, historyHash: H2, user: CHALLENGER, bond: 20000n * SAFE, isCommitment: false },
	{ answer: YES, historyHash: H3, user: CHALLENGER, bond: 40000n * SAFE, isCommitment: false },
];

const claim = (overrides: Partial<QuestionClaim> = {}): QuestionClaim => ({
	blockNumber: 26406474n,
	questionId: QUESTION_ID,
	finalized: true,
	finalizeTimestamp: FINALIZE_TIMESTAMP,
	historyHash: H3,
	answers: ANSWERS,
	balances: { [PROPOSER]: 0n, [CHALLENGER]: 0n },
	...overrides,
});

const decode = (data: Hex | null) =>
	decodeFunctionData({ abi: REALITY_ETH_ERC20_ABI, data: data as Hex });

describe("claimArguments", () => {
	it("walks the full history from the newest answer back", () => {
		expect(claimArguments(claim())).toEqual({
			historyHashes: [H2, H1, zeroHash],
			addrs: [CHALLENGER, CHALLENGER, PROPOSER],
			bonds: [40000n * SAFE, 20000n * SAFE, 10000n * SAFE],
			answers: [YES, NO, YES],
		});
	});

	it("claims only the answers up to the stored history hash after a partial claim", () => {
		expect(claimArguments(claim({ historyHash: H2 }))).toEqual({
			historyHashes: [H1, zeroHash],
			addrs: [CHALLENGER, PROPOSER],
			bonds: [20000n * SAFE, 10000n * SAFE],
			answers: [NO, YES],
		});
	});

	it("refuses a question that is already claimed", () => {
		expect(() => claimArguments(claim({ historyHash: zeroHash }))).toThrow("is already claimed");
	});

	it("refuses a question that is not finalized", () => {
		expect(() => claimArguments(claim({ finalized: false }))).toThrow("is not finalized");
	});

	it("refuses commitments, which need a reveal first", () => {
		const answers = ANSWERS.map((answer, i) =>
			i === 1 ? { ...answer, isCommitment: true } : answer,
		);
		expect(() => claimArguments(claim({ answers }))).toThrow(`has a commitment by ${CHALLENGER}`);
	});

	it("refuses a history that does not hash to the logged history hashes", () => {
		const answers = ANSWERS.map((answer, i) => (i === 0 ? { ...answer, bond: SAFE } : answer));
		expect(() => claimArguments(claim({ answers }))).toThrow("does not hash to");
	});

	it("refuses a history that does not reach the stored history hash", () => {
		expect(() => claimArguments(claim({ answers: ANSWERS.slice(0, 2) }))).toThrow(
			`does not reach history hash ${H3}`,
		);
	});
});

describe("claimBundle", () => {
	it("claims the winnings, created at the finalization", () => {
		const [bundle, args] = claimBundle(ORACLE, claim());
		expect(args).toEqual(claimArguments(claim()));
		expect(bundle).toEqual({
			version: "1.0",
			chainId: "1",
			createdAt: Number(FINALIZE_TIMESTAMP) * 1000,
			meta: {},
			transactions: [
				{
					to: ORACLE,
					value: "0",
					data: expect.any(String),
					contractMethod: null,
					contractInputsValues: null,
				},
			],
		});
		const [claimWinnings] = bundle.transactions;
		expect(decode(claimWinnings.data)).toEqual({
			functionName: "claimWinnings",
			args: [
				QUESTION_ID,
				[H2, H1, zeroHash],
				[CHALLENGER, CHALLENGER, PROPOSER],
				[40000n * SAFE, 20000n * SAFE, 10000n * SAFE],
				[YES, NO, YES],
			],
		});
	});
});

// A chain whose block `n` has timestamp `12 n`, up to block `HEAD`.
const HEAD = 2000n;
const BLOCK_TIME = 12n;
// A 600 second (50 block) timeout.
const TIMEOUT = 600n;
const fastBackoff = backoff({ delays: [0, 0] });

type Logged = Answer & { block: bigint };

/** Serves the oracle state and the `LogNewAnswer` logs of `answers`, recording log ranges. */
const fakeOracle = (
	answers: Logged[],
	{ finalizeTimestamp = 0n, finalized = true, historyHash = H3 } = {},
) => {
	const ranges: [bigint, bigint][] = [];
	const client = createClient({
		transport: custom(
			{
				async request({ method, params }) {
					if (method === "eth_blockNumber") return toHex(HEAD);
					if (method === "eth_getBlockByNumber") {
						const [tag] = params as [string];
						const number = tag === "latest" ? HEAD : BigInt(tag);
						return { number: toHex(number), timestamp: toHex(number * BLOCK_TIME) };
					}
					if (method === "eth_getLogs") {
						const [filter] = params as [
							{ address: Address; topics: (Hex | null)[]; fromBlock: Hex; toBlock: Hex },
						];
						expect(filter.address.toLowerCase()).toBe(ORACLE.toLowerCase());
						expect(filter.topics[1]).toBe(QUESTION_ID);
						const [from, to] = [BigInt(filter.fromBlock), BigInt(filter.toBlock)];
						ranges.push([from, to]);
						return answers
							.filter(({ block }) => block >= from && block <= to)
							.map((answer, i) => ({
								address: ORACLE.toLowerCase(),
								topics: encodeEventTopics({
									abi: REALITY_ETH_ERC20_ABI,
									eventName: "LogNewAnswer",
									args: { question_id: QUESTION_ID, user: answer.user },
								}),
								data: encodeAbiParameters(
									[
										{ type: "bytes32" },
										{ type: "bytes32" },
										{ type: "uint256" },
										{ type: "uint256" },
										{ type: "bool" },
									],
									[
										answer.answer,
										answer.historyHash,
										answer.bond,
										answer.block * BLOCK_TIME,
										answer.isCommitment,
									],
								),
								blockNumber: toHex(answer.block),
								blockHash: toHex(answer.block, { size: 32 }),
								transactionHash: toHex(answer.block, { size: 32 }),
								transactionIndex: "0x0",
								logIndex: toHex(i),
								removed: false,
							}));
					}
					if (method === "eth_call") {
						const [{ to, data }] = params as [{ to: Address; data: Hex }];
						expect(to.toLowerCase()).toBe(ORACLE.toLowerCase());
						const { functionName } = decodeFunctionData({ abi: REALITY_ETH_ERC20_ABI, data });
						const results: Record<string, unknown> = {
							isFinalized: finalized,
							getFinalizeTS: Number(finalizeTimestamp),
							getTimeout: Number(TIMEOUT),
							getHistoryHash: historyHash,
							balanceOf: 0n,
						};
						return encodeFunctionResult({
							abi: REALITY_ETH_ERC20_ABI,
							functionName,
							result: results[functionName],
						} as never);
					}
					throw new Error(`unexpected RPC ${method}`);
				},
			},
			{ retryCount: 0 },
		),
	});
	return { client, ranges };
};

const lookup = (oracle: ReturnType<typeof fakeOracle>, blockPageSize: bigint) =>
	questionClaim(
		oracle.client,
		{ oracle: ORACLE, questionId: QUESTION_ID, blockPageSize },
		{ withBackoff: fastBackoff },
	);

// The answers at blocks 910, 911 and 950, each less than a timeout after the one before it. The
// question finalizes a timeout after the last answer, at block 1000.
const [A1, A2, A3] = ANSWERS;
const LOGGED: Logged[] = [
	{ ...A1, block: 910n },
	{ ...A2, block: 911n },
	{ ...A3, block: 950n },
];
const FINALIZED = 950n * BLOCK_TIME + TIMEOUT;

describe("questionClaim", () => {
	it("finds a single answer in the page at the finalization", async () => {
		const oracle = fakeOracle([{ ...A1, block: 980n }], {
			finalizeTimestamp: 980n * BLOCK_TIME + TIMEOUT,
			historyHash: H1,
		});
		const claim = await lookup(oracle, 100n);
		expect(claim).toEqual({
			blockNumber: HEAD,
			questionId: QUESTION_ID,
			finalized: true,
			finalizeTimestamp: 980n * BLOCK_TIME + TIMEOUT,
			historyHash: H1,
			answers: [A1],
			balances: { [PROPOSER]: 0n },
		});
		expect(oracle.ranges).toEqual([[931n, 1030n]]);
	});

	it("walks back page by page until the first answer, across page boundaries", async () => {
		const oracle = fakeOracle(LOGGED, { finalizeTimestamp: FINALIZED });
		const claim = await lookup(oracle, 45n);
		expect(claim.answers).toEqual(ANSWERS);
		expect(claim.balances).toEqual({ [PROPOSER]: 0n, [CHALLENGER]: 0n });
		// The second answer starts a page and the first one ends the next page, which is the last
		// one requested.
		expect(oracle.ranges).toEqual([
			[956n, 1000n],
			[911n, 955n],
			[866n, 910n],
		]);
		expect(claimArguments(claim).answers).toEqual([YES, NO, YES]);
	});

	it("requests nothing for a question without answers", async () => {
		const oracle = fakeOracle([], {
			finalizeTimestamp: 0n,
			finalized: false,
			historyHash: zeroHash,
		});
		const claim = await lookup(oracle, 45n);
		expect(claim.answers).toEqual([]);
		expect(claim.balances).toEqual({});
		expect(oracle.ranges).toEqual([]);
	});

	it("searches from the snapshot block while the question is still open", async () => {
		const oracle = fakeOracle([{ ...A1, block: HEAD - 10n }], {
			finalizeTimestamp: (HEAD - 10n) * BLOCK_TIME + TIMEOUT,
			finalized: false,
			historyHash: H1,
		});
		const claim = await lookup(oracle, 100n);
		expect(claim.answers).toEqual([A1]);
		expect(oracle.ranges).toEqual([[HEAD - 99n, HEAD]]);
	});

	it("refuses a history whose first answer is not within a timeout of the oldest", async () => {
		const oracle = fakeOracle(LOGGED.slice(1), { finalizeTimestamp: FINALIZED });
		await expect(lookup(oracle, 45n)).rejects.toThrow(
			`answer history of question ${QUESTION_ID} is incomplete: no answer before history ` +
				`hash ${H2} from block 821`,
		);
		// The page starting at block 821 is the first that reaches a timeout (50 blocks) before
		// the second answer at block 911.
		expect(oracle.ranges.at(-1)).toEqual([821n, 865n]);
	});

	it("refuses a finalized question without any answer within a timeout of it", async () => {
		const oracle = fakeOracle([], { finalizeTimestamp: FINALIZED });
		await expect(lookup(oracle, 45n)).rejects.toThrow("no answer before its finalization");
	});

	it.each([0n, -1n])("refuses a block page size of %s", async (blockPageSize) => {
		const oracle = fakeOracle(LOGGED, { finalizeTimestamp: FINALIZED });
		await expect(lookup(oracle, blockPageSize)).rejects.toThrow("block page size must be positive");
		expect(oracle.ranges).toEqual([]);
	});
});
