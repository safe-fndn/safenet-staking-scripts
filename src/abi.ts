import { parseAbi } from "viem";

export const STAKING_ABI = parseAbi([
	"event StakeIncreased(address indexed staker, address indexed validator, uint256 amount)",
	"event WithdrawalInitiated(address indexed staker, address indexed validator, uint64 indexed withdrawalId, uint256 amount)",
	"event ValidatorUpdated(address indexed validator, bool isRegistered)",
	"function SAFE_TOKEN() external view returns (address token)",
	"function totalStakedAmount() external view returns (uint256 amount)",
]);

export const DELEGATE_REGISTRY_ABI = parseAbi([
	"event SetDelegate(address indexed delegator, bytes32 indexed id, address indexed delegate)",
	"event ClearDelegate(address indexed delegator, bytes32 indexed id, address indexed delegate)",
]);

export const SANCTIONS_LIST_ABI = parseAbi([
	"event SanctionedAddressesAdded(address[] addrs)",
	"event SanctionedAddressesRemoved(address[] addrs)",
]);

export const COORDINATOR_ABI = parseAbi([
	"event KeyGenConfirmed(bytes32 indexed gid, address participant, bool confirmed)",
	"event Sign(address indexed initiator, bytes32 indexed gid, bytes32 indexed message, bytes32 sid, uint64 sequence)",
	"event SignShared(bytes32 indexed sid, bytes32 indexed selectionRoot, address participant, uint256 z)",
	"event SignCompleted(bytes32 indexed sid, bytes32 indexed selectionRoot, ((uint256 x, uint256 y) r, uint256 z) signature)",
]);

export const CONSENSUS_ABI = parseAbi([
	"event ValidatorStakerSet(address indexed validator, address staker)",
	"event TransactionProposed(bytes32 indexed safeTxHash, bytes32 indexed safeId, address indexed oracle, uint64 epoch, bytes oracleData, (uint256 chainId, address safe, address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 nonce) transaction)",
	"event TransactionAttested(bytes32 indexed safeTxHash, bytes32 indexed safeId, address indexed oracle, uint64 epoch, bytes32 oracleDataHash, bytes32 signatureId, ((uint256 x, uint256 y) r, uint256 z) attestation)",
	"function getCoordinator() external view returns (address coordinator)",
]);

export const SENTINEL_ORACLE_ABI = parseAbi([
	"event NewRequest(bytes32 indexed requestId, address indexed sponsor, uint96 fee, uint96 bondTarget, uint24 daoFeeShare, uint96 slashAmount, uint64 commitDeadline, uint64 revealDeadline)",
	"event Revealed(bytes32 indexed requestId, address indexed sentinel, bool approved, uint96 bondAmount, string reason)",
	"event OracleResult(bytes32 indexed requestId, address indexed sponsor, bytes result, bool approved)",
]);

export const ERC20_ABI = parseAbi([
	"function approve(address spender, uint256 amount) external returns (bool success)",
	"function transfer(address to, uint256 amount) external returns (bool success)",
]);

export const CUMULATIVE_MERKLE_DROP_ABI = parseAbi([
	"function merkleRoot() external view returns (bytes32 merkleRoot)",
	"function setMerkleRoot(bytes32 merkleRoot_) external",
]);

export const ENS_REGISTRY_ABI = parseAbi([
	"function resolver(bytes32 node) external view returns (address resolver)",
]);

export const ENS_RESOLVER_ABI = parseAbi([
	"function contenthash(bytes32 node) external view returns (bytes hash)",
	"function setContenthash(bytes32 node, bytes hash) external",
]);

export const MULTI_SEND_ABI = parseAbi(["function multiSend(bytes transactions) external payable"]);

export const REALITY_MODULE_ABI = parseAbi([
	"event ProposalQuestionCreated(bytes32 indexed questionId, string indexed proposalId)",
	"function questionIds(bytes32 questionHash) external view returns (bytes32 questionId)",
	"function executedProposalTransactions(bytes32 questionHash, bytes32 txHash) external view returns (bool executed)",
	"function avatar() external view returns (address avatar)",
	"function target() external view returns (address target)",
	"function oracle() external view returns (address oracle)",
	"function template() external view returns (uint256 template)",
	"function questionArbitrator() external view returns (address arbitrator)",
	"function minimumBond() external view returns (uint256 minimumBond)",
	"function questionTimeout() external view returns (uint32 timeout)",
	"function questionCooldown() external view returns (uint32 cooldown)",
	"function answerExpiration() external view returns (uint32 expiration)",
	"function addProposal(string proposalId, bytes32[] txHashes) external",
	"function executeProposalWithIndex(string proposalId, bytes32[] txHashes, address to, uint256 value, bytes data, uint8 operation, uint256 txIndex) external",
]);

export const REALITY_ETH_ERC20_ABI = parseAbi([
	"event LogNewQuestion(bytes32 indexed question_id, address indexed user, uint256 template_id, string question, bytes32 indexed content_hash, address arbitrator, uint32 timeout, uint32 opening_ts, uint256 nonce, uint256 created)",
	"function token() external view returns (address token)",
	"function submitAnswerERC20(bytes32 questionId, bytes32 answer, uint256 maxPrevious, uint256 tokens) external",
	"event LogNewAnswer(bytes32 answer, bytes32 indexed question_id, bytes32 history_hash, address indexed user, uint256 bond, uint256 ts, bool is_commitment)",
	"function isFinalized(bytes32 question_id) external view returns (bool)",
	"function getHistoryHash(bytes32 question_id) external view returns (bytes32)",
	"function getFinalizeTS(bytes32 question_id) external view returns (uint32)",
	"function getTimeout(bytes32 question_id) external view returns (uint32)",
	"function isPendingArbitration(bytes32 question_id) external view returns (bool)",
	"function getBestAnswer(bytes32 question_id) external view returns (bytes32)",
	"function getBond(bytes32 question_id) external view returns (uint256)",
	"function claimWinnings(bytes32 question_id, bytes32[] history_hashes, address[] addrs, uint256[] bonds, bytes32[] answers) external",
	"function balanceOf(address account) external view returns (uint256)",
]);
