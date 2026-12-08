import {
	type Address,
	createClient,
	custom,
	decodeFunctionData,
	encodeFunctionResult,
	type Hex,
	toHex,
	zeroHash,
} from "viem";
import { describe, expect, it } from "vitest";
import { CONFIG } from "../../tests/harness/governance.js";
import { REALITY_ETH_ERC20_ABI } from "../abi.js";
import { backoff } from "../utils/backoff.js";
import {
	describeAnswer,
	executableLine,
	type QuestionStatus,
	questionLines,
	questionStatus,
	realityUrl,
	transactionUrl,
} from "./questions.js";

const SAFE = 10n ** 18n;
const YES: Hex = `0x${"0".repeat(63)}1`;
const NO: Hex = zeroHash;
const INVALID: Hex = `0x${"ff".repeat(32)}`;
const QUESTION_ID: Hex = "0x743361F289D85F129914E285B4309E177F16A598EE142EFA34FA55EB7BD90931";
const ASKED_TX: Hex = "0xbc8c1133db03f6069f7a868ad9fef43cfc5f786f621bf30c722ed0eef478d7c8";
// 2026-12-08T10:39:11Z, and the finalization one day later.
const CREATED = 1796726351n;
const FINALIZE = CREATED + 86400n;
const QUESTION = {
	questionId: QUESTION_ID,
	question: "question",
	transactionHash: ASKED_TX,
	created: CREATED,
};
const POLICY = {
	minimumBond: 10000n * SAFE,
	questionCooldown: 86400,
	answerExpiration: 604800,
};

/** An unfinalized Yes with the minimum bond, unless overridden. */
const status = (overrides: Partial<QuestionStatus> = {}): QuestionStatus => ({
	bestAnswer: YES,
	bond: 10000n * SAFE,
	finalized: false,
	finalizeTimestamp: FINALIZE,
	pendingArbitration: false,
	...overrides,
});
const NO_ANSWER = { bestAnswer: zeroHash, bond: 0n, finalizeTimestamp: 0n };
const COMMITMENT_ONLY = { bestAnswer: zeroHash, bond: 20000n * SAFE, finalizeTimestamp: 0n };

const lines = (state: QuestionStatus) => questionLines(QUESTION, state, CONFIG.oracle);
const executable = (state: QuestionStatus, policy = POLICY) => executableLine(state, policy);

describe("links", () => {
	it("keys the Reality.eth page by lowercase oracle and question ID", () => {
		expect(realityUrl(CONFIG.oracle, QUESTION_ID)).toBe(
			"https://reality.eth.limo/#!/network/1/question/" +
				"0xdd34d37abd603658b039bb46f25769e21e252a43-" +
				"0x743361f289d85f129914e285b4309e177f16a598ee142efa34fa55eb7bd90931",
		);
	});

	it("points a transaction at Etherscan", () => {
		expect(transactionUrl(ASKED_TX)).toBe(`https://etherscan.io/tx/${ASKED_TX}`);
	});
});

describe("describeAnswer", () => {
	it.each([
		[YES, "Yes"],
		[NO, "No"],
		[INVALID, "INVALID"],
		[`0x${"0".repeat(63)}2`, `0x${"0".repeat(63)}2`],
	] as const)("decodes %s", (value, text) => {
		expect(describeAnswer(value)).toBe(text);
	});
});

describe("questionStatus", () => {
	const BLOCK = 4242n;

	it("reads the oracle getters at the snapshot block, not the answer logs", async () => {
		const calls: { functionName: string; to: Address; blockTag: string }[] = [];
		const results = {
			getBestAnswer: YES,
			getBond: 20000n * SAFE,
			isFinalized: true,
			getFinalizeTS: 1796726351,
			isPendingArbitration: false,
		} as const;
		const client = createClient({
			transport: custom(
				{
					async request({ method, params }) {
						if (method !== "eth_call") throw new Error(`unexpected RPC ${method}`);
						const [{ to, data }, blockTag] = params as [{ to: Address; data: Hex }, string];
						const { functionName, args } = decodeFunctionData({ abi: REALITY_ETH_ERC20_ABI, data });
						expect(args).toEqual([QUESTION_ID.toLowerCase()]);
						calls.push({ functionName, to, blockTag });
						return encodeFunctionResult({
							abi: REALITY_ETH_ERC20_ABI,
							functionName,
							result: results[functionName as keyof typeof results],
						} as never);
					},
				},
				{ retryCount: 0 },
			),
		});
		const read = await questionStatus(
			client,
			{ oracle: CONFIG.oracle, questionId: QUESTION_ID.toLowerCase() as Hex, blockNumber: BLOCK },
			{ withBackoff: backoff({ delays: [0] }) },
		);
		expect(read).toEqual({
			bestAnswer: YES,
			bond: 20000n * SAFE,
			finalized: true,
			finalizeTimestamp: 1796726351n,
			pendingArbitration: false,
		});
		expect(calls.map(({ functionName }) => functionName).sort()).toEqual(
			["getBestAnswer", "getBond", "getFinalizeTS", "isFinalized", "isPendingArbitration"].sort(),
		);
		expect(calls.every(({ blockTag }) => blockTag === toHex(BLOCK))).toBe(true);
		expect(calls.every(({ to }) => to.toLowerCase() === CONFIG.oracle.toLowerCase())).toBe(true);
	});
});

describe("questionLines", () => {
	it("prints the page, the ask and an unfinalized Yes with its bond", () => {
		expect(lines(status())).toEqual([
			`  Reality.eth:      ${realityUrl(CONFIG.oracle, QUESTION_ID)}`,
			`  Asked:            2026-12-08T10:39:11.000Z ${transactionUrl(ASKED_TX)}`,
			"  Answer:           Yes, highest bond 10000.0 SAFE",
			"  Finalizes:        2026-12-09T10:39:11.000Z, unless answered again",
		]);
	});

	it("labels the bond as the highest one, which an unrevealed commitment can have raised", () => {
		// A 10,000 SAFE Yes is standing; a 20,000 SAFE commitment on top of it raised the stored bond.
		expect(lines(status({ bond: 20000n * SAFE }))[2]).toBe(
			"  Answer:           Yes, highest bond 20000.0 SAFE",
		);
	});

	it("prints the current answer and bond, so a No on top of a Yes shows the No", () => {
		expect(lines(status({ bestAnswer: NO, bond: 20000n * SAFE }))[2]).toBe(
			"  Answer:           No, highest bond 20000.0 SAFE",
		);
	});

	it("prints no answer and no finalization time for an unanswered question", () => {
		expect(lines(status(NO_ANSWER)).slice(2)).toEqual(["  Answer:           none yet"]);
	});

	it("says a lone commitment is unrevealed and prints no finalization time", () => {
		expect(lines(status(COMMITMENT_ONLY)).slice(2)).toEqual([
			"  Answer:           committed, not revealed, highest bond 20000.0 SAFE",
		]);
	});

	it("prints a finalized question with its finalization time", () => {
		expect(lines(status({ finalized: true })).slice(3)).toEqual([
			"  Finalized:        2026-12-09T10:39:11.000Z",
		]);
	});

	it("prints pending arbitration instead of a finalization time", () => {
		expect(lines(status({ pendingArbitration: true })).slice(3)).toEqual([
			"  Finalizes:        pending arbitration",
		]);
	});
});

describe("executableLine", () => {
	it("prints the window from after the cooldown to the expiry of a final Yes", () => {
		expect(executable(status({ finalized: true }))).toBe(
			"  Executable:       after 2026-12-10T10:39:11.000Z until 2026-12-16T10:39:11.000Z",
		);
	});

	it("marks a window that depends on the answer standing", () => {
		expect(executable(status())).toBe(
			"  Executable:       after 2026-12-10T10:39:11.000Z until 2026-12-16T10:39:11.000Z, if the answer stands",
		);
	});

	it("has no end without an answer expiration", () => {
		expect(executable(status({ finalized: true }), { ...POLICY, answerExpiration: 0 })).toBe(
			"  Executable:       after 2026-12-10T10:39:11.000Z, with no expiry",
		);
	});

	it("says a Yes below the minimum bond cannot execute", () => {
		expect(executable(status({ bond: 9999n * SAFE, finalized: true }))).toBe(
			"  Executable:       no, highest bond 9999.0 SAFE is below the minimum 10000.0 SAFE",
		);
	});

	it.each([
		["No", status({ bestAnswer: NO, finalized: true })],
		["INVALID", status({ bestAnswer: INVALID, finalized: true })],
		["no answer", status(NO_ANSWER)],
		["an unrevealed commitment", status(COMMITMENT_ONLY)],
		["a No on top of a Yes", status({ bestAnswer: NO, bond: 20000n * SAFE })],
		["a Yes pending arbitration", status({ pendingArbitration: true })],
	])("prints nothing for %s", (_, state) => {
		expect(executable(state)).toBeNull();
	});
});
