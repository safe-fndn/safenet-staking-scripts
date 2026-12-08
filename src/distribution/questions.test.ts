import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { CONFIG } from "../../tests/harness/governance.js";
import { questionLines, realityUrl, transactionUrl } from "./questions.js";

const QUESTION_ID: Hex = "0x743361F289D85F129914E285B4309E177F16A598EE142EFA34FA55EB7BD90931";
const ASKED_TX: Hex = "0xbc8c1133db03f6069f7a868ad9fef43cfc5f786f621bf30c722ed0eef478d7c8";
// 2026-12-08T10:39:11Z
const CREATED = 1796726351n;
const QUESTION = {
	questionId: QUESTION_ID,
	question: "question",
	transactionHash: ASKED_TX,
	created: CREATED,
};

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

describe("questionLines", () => {
	it("prints the page and the UTC time and transaction of the ask", () => {
		expect(questionLines(QUESTION, CONFIG.oracle)).toEqual([
			`  Reality.eth:      ${realityUrl(CONFIG.oracle, QUESTION_ID)}`,
			`  Asked:            2026-12-08T10:39:11.000Z ${transactionUrl(ASKED_TX)}`,
		]);
	});
});
