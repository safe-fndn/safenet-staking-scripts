/**
 * What `cmd:verify` reports about each Reality Module question beyond its text: where to read it
 * and when it was asked.
 */

import type { Address, Hex } from "viem";
import { mainnet } from "viem/chains";
import { formatTimestamp } from "../utils/format.js";
import type { ProposalQuestion } from "./onchain.js";
import { GOVERNANCE_CHAIN_ID } from "./transactions.js";

/** The Reality.eth page of a question, which the dapp keys by lowercase oracle and ID. */
export const realityUrl = (oracle: Address, questionId: Hex): string =>
	`https://reality.eth.limo/#!/network/${GOVERNANCE_CHAIN_ID}/question/` +
	`${oracle.toLowerCase()}-${questionId.toLowerCase()}`;

/** The block explorer page of a transaction on the governance chain. */
export const transactionUrl = (hash: Hex): string =>
	`${mainnet.blockExplorers.default.url}/tx/${hash}`;

const line = (label: string, value: string): string => `${`  ${label}:`.padEnd(20)}${value}`;

/**
 * The indented lines under a question: its Reality.eth page, and when and in which transaction it
 * was asked.
 */
export const questionLines = (
	{ questionId, transactionHash, created }: ProposalQuestion,
	oracle: Address,
): string[] => [
	line("Reality.eth", realityUrl(oracle, questionId)),
	line("Asked", `${formatTimestamp(created)} ${transactionUrl(transactionHash)}`),
];
