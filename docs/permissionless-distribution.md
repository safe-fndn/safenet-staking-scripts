# Permissionless Distribution Runbook

Anyone can export, verify, propose, answer and execute a reward distribution. This repository provides tooling to fetch and build the canonical rewards distribution for any new rewards period, based on the previous distribution onchain. The onchain Merkle root and ENS `contenthash` are the canonical references.

## Requirements

1. Install Node JS LTS (currently v24)
2. Install NPM dependencies with `npm ci`

## Export and Verify

The rewards distribution should use the latest commit on the `main` branch at the time of rewards computation.

```sh
npm run --silent cmd:status                                           # next period and whether it has settled
npm run --silent cmd:export -- --out=./distribution                   # distribution files for that period
npm run --silent cmd:verify -- --cid="$(cat ./distribution/cid.txt)"  # independent verification
```

All three commands resolve the previous rewards distribution from the current ENS `contenthash` of `rewards.safenet-gov.eth`. The period is always the two weeks after it (noting that the first rewards period starts on October 14th, 2026 at 00:00:00 UTC). Export and verify fail until the period has settled, which `cmd:status` reports as `"settled": true`. `--out` must be missing or empty. See the [command reference](../README.md#cmdstatus) for flags and output.

`--previousCar=<file>` replaces the gateway as the source of the previous rewards distribution (in case an IPFS gateway is not available). Note that the CAR's CID must exactly match the previous distribution's `contenthash` ENS record. To create the CAR from an IPFS node that has the pinned CID, run `ipfs dag export <ENS-pinned CID> > previous.car`.

### Docker

To run from Docker:

```sh
docker run \
  --rm \
  --env-file .env \
  -e DATABASE_FILE=/safenet.aegis.db \
  -v ./safenet.db:/safenet.aegis.db \
  -v "$PWD/out:/out" \
  ghcr.io/safe-fndn/safenet-staking-scripts:main \
  export --out=/out/distribution

docker run \
  --rm \
  --env-file .env \
  -e DATABASE_FILE=/safenet.aegis.db \
  -v ./safenet.db:/safenet.aegis.db \
  ghcr.io/safe-fndn/safenet-staking-scripts:main \
  verify --cid="$(cat out/distribution/cid.txt)"
```

## Review

Run `cmd:verify` again after the proposal and before every answer. It rebuilds the package, re-derives the Governance Safe transaction and checks every Reality Module question asked since the period settled, whatever its proposal ID.

| Output                                                                                                       | Exit | Action                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `Proposal: none yet`, `OK`                                                                                   | 0    | Nothing proposed since settlement yet. Propose after review.                                                                                    |
| `Proposal: current question mapping <id>, executed` or `not executed`, `Matching Question: <id>` lines, `OK` | 0    | Every question since settlement proposes exactly the derived transaction. Answer the **current mapping**, not an older matching ID.             |
| `Other questions: <id> does not propose this distribution: answer No`, `FAILED`                              | 1    | Answer **No** to each listed question (see [Superseded and Invalid Proposals](#superseded-and-invalid-proposals)), even next to a matching one. |
| `CID mismatch: expected <cid>, derived <cid>`, `FAILED`                                                      | 1    | Your checkout derives another package. Compare code, lockfile and `kyc.json`.                                                                   |
| An error                                                                                                     | 1    | Not verified. A period that has not settled fails here too.                                                                                     |

Then review the summary. `Zodiac Tx Hash` is the Reality Module's hash of the Governance Safe batch, not an Ethereum transaction. Under each question you get its Reality.eth link, when and in which transaction it was asked, its current answer with the highest bond (an unrevealed commitment can raise it), and its finalization time. The question the module currently points at also gets an `Executable` line: the module's timing window, which starts strictly after the cooldown and ends inclusive at the expiry. It holds only while the answer and bond stand. Execution also needs the batch's calls to succeed, for example the Governance Safe must hold the SAFE it transfers.

- The period, the previous and package CIDs, the Merkle root, the `Additional Amount` transferred to the drop, the validator stake rewards, commission and unpaid budget, and the sentinel grants and forfeitures. Reward totals are before sanctions and KYC filters; withheld amounts stay funded in `Additional Amount`.
- `Sanctions Lists`: the `data-YYYY-MM-DD` snapshot release of the sanctions lists, the newest whose UTC day ended by the period end. `cmd:sanctions` uses the moving `latest` lists instead.
- `New KYC Approvals` and each `New KYC Approval` line: compare them with the reviewed history of `src/distribution/kyc.json` (`git log -p -- src/distribution/kyc.json`).

Finally review the exported `proposal.json` (run `sha256sum -c SHA256SUMS` from the output directory, and compare `cid.txt` with your independently derived CID). Its `proposalId` is the package CID, its `questionId` the nonce-0 question, and its `transaction` (with Zodiac `hash`, nonce 0) is a single zero-value **delegatecall** (`operation: 1`) to the canonical `MultiSendCallOnly`, `0x9641d764fc13c8B624c04430C7356C1C7C8102e2`. Its `calls` are the three batched calls, each `operation: 0`, in this order:

1. SAFE `transfer(CumulativeMerkleDrop, additionalAmount)`, present even when the amount is 0.
2. `CumulativeMerkleDrop.setMerkleRoot(merkleRoot)`.
3. The ENS resolver's `setContenthash(namehash("rewards.safenet-gov.eth"), 0xe301 ‖ CID)`.

Decode them in the Transaction Builder or any ABI decoder, and check the targets, amount, root and CID against the summary. The batch is atomic: if any call reverts, nothing executes, so the root and the `contenthash` never disagree.

## Propose, Answer, Execute and Claim

Load the bundles into the Transaction Builder of **any** Safe on Ethereum mainnet; the Governance Safe executes the batch through its Reality Module.

1. **Propose and answer Yes:** execute `propose.json` as one batch. It calls `addProposal(CID, [hash])`, approves the module's `minimumBond` of the bond token to the oracle, then calls `submitAnswerERC20(questionId, bytes32(1), 0, minimumBond)`. The proposing Safe needs the bond token. The bundle creates the original nonce-0 question and posts its first answer; it cannot be used for an existing proposal or a re-asked question. Review and run `cmd:verify` before submitting, then rerun it after confirmation. For existing questions, answer manually as in [Challenges](#challenges).
2. **Execute:** once the answer is final **Yes**, the cooldown has passed and the answer has not expired, `execute.json` calls `executeProposalWithIndex(CID, [hash], MultiSendCallOnly, 0, data, 1, 0)`. It uses the module's current question mapping, so it also works after a re-ask. Then check the module's execution flag, the drop's `merkleRoot()` and the ENS `contenthash`. The Governance Safe must hold the SAFE to transfer, or the execution reverts.
3. **Claim:** once the question is final, run `npm run cmd:claim -- --question="$(jq -r .questionId ./distribution/proposal.json)" --out=./claim` (or the re-asked question's ID) and execute `claim.json` from any Safe. It calls `claimWinnings` with the question's answer history, which credits the winners' oracle balances. It does not withdraw them: the oracle spends a balance before pulling tokens for the next bond, so leaving it there saves gas. For any question you answered **No**, such as a different question, pass its ID with `--question=<questionId>` once it is final. The summary lists every answerer's oracle balance.

## Challenges

To counter a wrong answer, from any account holding the bond token:

1. Read `getBond(id)` as `B`, and check that the question is neither finalized nor pending arbitration. Use the current mapping as `id`, and `token()` and the oracle from the module.
2. Pick a bond `N >= 2 × B` in token base units (or `N >= getMinBond(id)` if nobody has answered). A **Yes** that should execute also needs `N >= minimumBond()`.
3. Call `approve(oracle, N)` on the bond token, then `submitAnswerERC20(id, answer, maxPrevious, N)` on the oracle, with `answer` **No** = `bytes32(0)` or **Yes** = `bytes32(1)`.
4. `maxPrevious` is an optional front-running guard: set to `B`, the call reverts if someone raised the bond first. The oracle only checks it when it is greater than 0, so `0` disables it. A repeated answer with an equal bond reverts because the bond must at least double.
5. The timeout restarts with every answer. Keep watching until the question is finalized.

## Superseded and Invalid Proposals

**Different or superseded questions.** Answer **No** to every question `cmd:verify` lists under `Other questions`, and to any proposal that a corrected distribution supersedes, then let it run out. A final **No** never executes. A final **Yes** stays executable until `answerExpiration()` after finalization, so a superseded Yes must be vetoed or left to expire; exporting a replacement distribution does not cancel it. After expiry, anyone can call `markProposalWithExpiredAnswerAsInvalid(keccak256(question))` on the module to clear it.

**Re-asking an invalidated question.** If Reality.eth finalizes the question as invalid (`resultFor(id) == INVALIDATED()`), call the module's `addProposalWithNonce(CID, [hash], nonce)` with an unused `nonce > 0`, and check the new ID against `getQuestionId(question, nonce)`. `cmd:verify` still reports the re-asked question as matching. The combined `propose.json` bundle cannot be reused, so answer the new ID manually as in [Challenges](#challenges); `execute.json` still works. A question finalized **No**, an expired **Yes**, or a module mapping set to `INVALIDATED()` (by the owner or by a veto) can never be re-asked, and the same distribution cannot be proposed again; a corrected one needs a new export.

**SEF veto.** The `RealityVetoModule` on the Governance Safe lets its `VETOER()`, an SEF Safe, call `vetoProposal(bytes32 questionHash)` with the proposal's question hash, which has the Governance Safe mark the proposal invalid on the Reality Module (`markProposalAsInvalidByHash`). A veto blocks the **whole** update, because it is a single transaction: the transfer, the Merkle root and the `contenthash` all stay unchanged, with no partial execution. It must land before execution, so the cooldown is the veto window, and it cannot undo an executed proposal.

## KYC Changes (SEF)

SEF changes KYC only through a reviewed PR to `src/distribution/kyc.json`, which every export and verifier reads (see [Distribution Inputs](../AGENTS.md#distribution-inputs)):

- `threshold` is a positive decimal amount of SAFE. Payouts at or above it to unapproved accounts are withheld in `kycAmount`.
- To approve an account, add its checksummed address in sorted position (by address bytes). Never remove one: approvals are sticky, and an export refuses to run while an account already approved in the rewards DB is missing from the file.
- Check the edit with `npx vitest run tests/kyc.test.ts`. The next export flags the new accounts before the period's payouts, releasing their withheld amounts in the same rebuild, and both `cmd:export` and `cmd:verify` list them as `New KYC Approval`.

Merge the change before the period's export, because exporters and verifiers must use the same file.
