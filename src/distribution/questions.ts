/**
 * What `cmd:verify` reports about each Reality Module question beyond its text: where to read it,
 * when it was asked, its current answer and bond, when it finalizes and when the module lets it
 * execute.
 */

import debug from "debug";
import { type Address, type Client, type Hex, numberToHex, zeroHash } from "viem";
import { readContract } from "viem/actions";
import { mainnet } from "viem/chains";
import { REALITY_ETH_ERC20_ABI, REALITY_MODULE_ABI } from "../abi.js";
import { type Backoff, backoff } from "../utils/backoff.js";
import { formatSafeToken, formatTimestamp } from "../utils/format.js";
import type { ProposalQuestion } from "./onchain.js";
import { GOVERNANCE_CHAIN_ID } from "./transactions.js";

const YES = numberToHex(1n, { size: 32 });
const INVALID: Hex = `0x${"ff".repeat(32)}`;

/**
 * A question's oracle state at one block, from the getters the Reality Module itself reads
 * (`resultFor`, `getBond`, `getFinalizeTS`), not from the newest `LogNewAnswer`. They return the
 * standing answer, its current deadline and the highest bond stored for the question.
 *
 * The log is the wrong source because revealing a commitment emits only `LogAnswerReveal`, so no
 * `LogNewAnswer` carries the revealed answer, and an arbitrator's ruling is logged with a zero
 * bond while the stored bond stays at the highest earlier one.
 *
 * A commitment raises `bond` but does not change `bestAnswer` or `finalizeTimestamp`. So a
 * positive bond with a zero deadline means commitments exist and no answer has taken effect yet.
 * A commitment on top of a standing answer cannot be told apart without the logs, and the bond
 * then belongs to the commitment, not to the standing answer.
 */
export type QuestionStatus = {
	bestAnswer: Hex;
	/** The highest bond stored for the question, whichever submission it came from. */
	bond: bigint;
	finalized: boolean;
	/** Zero until an answer takes effect. */
	finalizeTimestamp: bigint;
	pendingArbitration: boolean;
};

/** The Reality.eth page of a question, which the dapp keys by lowercase oracle and ID. */
export const realityUrl = (oracle: Address, questionId: Hex): string =>
	`https://reality.eth.limo/#!/network/${GOVERNANCE_CHAIN_ID}/question/` +
	`${oracle.toLowerCase()}-${questionId.toLowerCase()}`;

/** The block explorer page of a transaction on the governance chain. */
export const transactionUrl = (hash: Hex): string =>
	`${mainnet.blockExplorers.default.url}/tx/${hash}`;

/** The module settings that decide when a Yes can execute. */
export type ExecutionPolicy = {
	minimumBond: bigint;
	questionCooldown: number;
	answerExpiration: number;
};

/**
 * Reads the execution settings of the Reality Module at `blockNumber`. The module owner can change
 * them, so they must come from the block the questions are read at, not from an earlier one.
 */
export const executionPolicy = async (
	client: Client,
	{ module, blockNumber }: { module: Address; blockNumber: bigint },
	options: { withBackoff?: Backoff } = {},
): Promise<ExecutionPolicy> => {
	const withBackoff = options.withBackoff ?? backoff({ debug: debug("safenet:questions") });
	const read = (functionName: "minimumBond" | "questionCooldown" | "answerExpiration") =>
		withBackoff(() =>
			readContract(client, { address: module, abi: REALITY_MODULE_ABI, functionName, blockNumber }),
		);
	const [minimumBond, questionCooldown, answerExpiration] = await Promise.all([
		read("minimumBond"),
		read("questionCooldown"),
		read("answerExpiration"),
	]);
	return {
		minimumBond: minimumBond as bigint,
		questionCooldown: questionCooldown as number,
		answerExpiration: answerExpiration as number,
	};
};

/** Reads a question's answer, bond and finalization from the oracle at `blockNumber`. */
export const questionStatus = async (
	client: Client,
	{ oracle, questionId, blockNumber }: { oracle: Address; questionId: Hex; blockNumber: bigint },
	options: { withBackoff?: Backoff } = {},
): Promise<QuestionStatus> => {
	const withBackoff = options.withBackoff ?? backoff({ debug: debug("safenet:questions") });
	const at = { address: oracle, abi: REALITY_ETH_ERC20_ABI, args: [questionId] as const };
	const [bestAnswer, bond, finalized, finalizeTimestamp, pendingArbitration] = await Promise.all([
		withBackoff(() => readContract(client, { ...at, functionName: "getBestAnswer", blockNumber })),
		withBackoff(() => readContract(client, { ...at, functionName: "getBond", blockNumber })),
		withBackoff(() => readContract(client, { ...at, functionName: "isFinalized", blockNumber })),
		withBackoff(() => readContract(client, { ...at, functionName: "getFinalizeTS", blockNumber })),
		withBackoff(() =>
			readContract(client, { ...at, functionName: "isPendingArbitration", blockNumber }),
		),
	]);
	return {
		bestAnswer,
		bond,
		finalized,
		finalizeTimestamp: BigInt(finalizeTimestamp),
		pendingArbitration,
	};
};

/** `bytes32(1)` is Yes, `bytes32(0)` is No, all ones is Reality.eth's invalid answer. */
export const describeAnswer = (answer: Hex): string =>
	answer === YES ? "Yes" : answer === zeroHash ? "No" : answer === INVALID ? "INVALID" : answer;

const amount = (value: bigint): string => `${formatSafeToken(value).trim()} SAFE`;

const line = (label: string, value: string): string => `${`  ${label}:`.padEnd(20)}${value}`;

/**
 * The indented lines under a question: its Reality.eth page, when and in which transaction it was
 * asked, its current answer with the bond, and its finalization.
 */
export const questionLines = (
	{ questionId, transactionHash, created }: ProposalQuestion,
	{ bestAnswer, bond, finalized, finalizeTimestamp, pendingArbitration }: QuestionStatus,
	oracle: Address,
): string[] => {
	const lines = [
		line("Reality.eth", realityUrl(oracle, questionId)),
		line("Asked", `${formatTimestamp(created)} ${transactionUrl(transactionHash)}`),
	];
	if (finalizeTimestamp > 0n) {
		lines.push(line("Answer", `${describeAnswer(bestAnswer)}, highest bond ${amount(bond)}`));
	} else if (bond > 0n) {
		lines.push(line("Answer", `committed, not revealed, highest bond ${amount(bond)}`));
	} else {
		lines.push(line("Answer", "none yet"));
	}
	if (pendingArbitration) {
		lines.push(line("Finalizes", "pending arbitration"));
	} else if (finalized) {
		lines.push(line("Finalized", formatTimestamp(finalizeTimestamp)));
	} else if (finalizeTimestamp > 0n) {
		lines.push(line("Finalizes", `${formatTimestamp(finalizeTimestamp)}, unless answered again`));
	}
	return lines;
};

/**
 * The `Executable` line of the question that the module's mapping points at, or `null` when the
 * current answer is not a revealed Yes or the question is pending arbitration.
 *
 * The module executes a Yes whose bond is at least `minimumBond`, strictly after `questionCooldown`
 * past finalization and until `answerExpiration` past it, inclusive (with no end when that is 0).
 */
export const executableLine = (
	{ bestAnswer, bond, finalized, finalizeTimestamp, pendingArbitration }: QuestionStatus,
	{ minimumBond, questionCooldown, answerExpiration }: ExecutionPolicy,
): string | null => {
	if (bestAnswer !== YES || pendingArbitration) return null;
	if (bond < minimumBond) {
		return line(
			"Executable",
			`no, highest bond ${amount(bond)} is below the minimum ${amount(minimumBond)}`,
		);
	}
	const after = formatTimestamp(finalizeTimestamp + BigInt(questionCooldown));
	const until =
		answerExpiration === 0
			? ", with no expiry"
			: ` until ${formatTimestamp(finalizeTimestamp + BigInt(answerExpiration))}`;
	const caveat = finalized ? "" : ", if the answer stands";
	return line("Executable", `after ${after}${until}${caveat}`);
};
