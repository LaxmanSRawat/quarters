// Plain-words messages for every custom error the contracts can revert with
// (sprint 6 T2). The app decodes a revert with the ABI, then calls
// revertMessage(name, args). A test checks that every error in the ABIs has one.

import { formatUsd } from "./money.ts";

const STATES = ["funding", "active", "vacated", "settled", "cancelled"];
const SWAP_STATUSES = ["not started", "waiting for the landlord", "approved"];

const date = (seconds: unknown) =>
  new Date(Number(seconds) * 1000).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const usd = (v: unknown) => formatUsd(BigInt(v as bigint));

type Args = readonly unknown[];

export const REVERT_MESSAGES: Record<string, (a: Args) => string> = {
  AlreadyDisputed: () => "You've already disputed this.",
  AlreadyPaid: () => "This share is already paid.",
  ArbitrationClosed: () => "The mediator's 30 days are over. Anyone can now release this dispute to the tenant.",
  ArbitrationOpen: (a) => `The mediator can still decide until ${date(a[0])}.`,
  BadDates: () => "The funding deadline must be in the future, and the lease end must come after it.",
  BadSlots: () => "Pick at least one roommate on this lease.",
  BadTenantList: () => "Each roommate needs a different wallet address, with 1 to 5 roommates in all.",
  ClaimWindowClosed: () => "The 3-day damage claim window for this pass-on has closed.",
  ClaimWindowOpen: (a) => `The landlord can still claim damage until ${date(a[0])}. The pass-on can finish after that.`,
  ClaimsExceedShare: (a) => `Claims would add up to ${usd(a[0])}, more than the ${usd(a[1])} share.`,
  DeductionWindowClosed: () => "The 14-day deduction window has closed.",
  DeductionWindowOpen: (a) => `The landlord can still file deductions until ${date(a[0])}.`,
  DeductionsExceedShare: (a) =>
    `That would charge roommate ${Number(a[0]) + 1} ${usd(a[1])} in all, more than their ${usd(a[2])} share.`,
  DepositExceedsRent: (a) => `The deposit (${usd(a[0])}) can't be more than one month's rent (${usd(a[1])}).`,
  DisputeExceedsClaims: (a) => `You can dispute at most ${usd(a[1])}, the total claimed; you asked for ${usd(a[0])}.`,
  DisputeNotOpen: (a) => `Dispute ${Number(a[0]) + 1} is already closed.`,
  DisputeWindowClosed: () => "The 7-day dispute window has closed.",
  DisputeWindowOpen: (a) => `Tenants can still dispute until ${date(a[0])}. The landlord can collect after that.`,
  EmptyDescription: () => "Write what this is for.",
  FaucetLimitExceeded: (a) => `The test-dollar faucet gives at most ${usd(a[1])} at a time.`,
  FundingClosed: () => "The funding deadline has passed.",
  FundingStillOpen: () => "Funding is still open, so the lease can't expire yet.",
  InvalidArbitrator: () => "The mediator must be someone other than the landlord and the roommates.",
  InvalidTenant: () => "That wallet can't be a roommate on this lease (it's the landlord, the mediator or already on it).",
  LeaseNotOver: (a) => `Only the landlord can start move-out before the lease ends on ${date(a[0])}.`,
  NotArbitrator: () => "Only the mediator named in this lease can do this.",
  NotIncoming: () => "Only the incoming roommate named in this pass-on can do this.",
  NotLandlord: () => "Only the landlord can do this.",
  NotTenant: () => "Only a roommate on this lease can do this.",
  NotWholeCents: () => "Amounts must be whole cents.",
  NothingToCollect: () => "There's nothing to collect yet.",
  NothingToDispute: () => "There's nothing of yours to dispute here.",
  NothingToRedeem: () => "You have nothing left to withdraw.",
  NothingToRefund: () => "You have no refund waiting.",
  PriceTooLow: (a) => `The price (${usd(a[0])}) must be at least the share (${usd(a[1])}).`,
  ReportLocked: () => "The move-in report is locked once every share is paid.",
  SharesMismatch: (a) => `The shares add up to ${usd(a[0])}, but the deposit is ${usd(a[1])}.`,
  SlotNotOpen: (a) => `Slot ${Number(a[0]) + 1} isn't open.`,
  SplitMismatch: (a) =>
    `${usd(a[0])} to the tenant plus ${usd(a[1])} to the landlord must add up to the ${usd(a[2])} locked.`,
  SwapExists: (a) => `Roommate ${Number(a[0]) + 1} already has a pass-on in progress.`,
  TransfersDisabled: () => "Shares can't be sent to another wallet. They move only through a pass-on.",
  UnknownLease: (a) => `There's no lease number ${a[0]}.`,
  UnsupportedStablecoin: () => "This stablecoin isn't supported (it must have 6 decimals).",
  WrongState: (a) => `This can't be done while the lease is ${STATES[Number(a[0])] ?? "in its current state"}.`,
  WrongSwapStatus: (a) => `This can't be done while the pass-on is ${SWAP_STATUSES[Number(a[0])] ?? "in its current state"}.`,
  ZeroAddress: () => "A wallet address is missing.",
  ZeroAmount: () => "The amount must be more than zero (and at least a cent for each roommate charged).",
  ZeroHash: () => "Attach the evidence file first.",
  // OpenZeppelin errors that can surface through the lease or the stablecoin.
  EnforcedPause: () => "New leases are paused by the admin. Existing leases carry on.",
  ExpectedPause: () => "New leases aren't paused.",
  OwnableUnauthorizedAccount: () => "Only the Quarters admin can do this.",
  OwnableInvalidOwner: () => "That address can't own the factory.",
  ERC20InsufficientBalance: (a) => `Not enough test dollars: you have ${usd(a[1])} and need ${usd(a[2])}.`,
  ERC20InsufficientAllowance: (a) =>
    `Approve the lease to take ${usd(a[2])} first (approved so far: ${usd(a[1])}).`,
  ERC20InvalidApprover: () => "The approving wallet address is missing.",
  ERC20InvalidReceiver: () => "Test dollars can't be sent to that address.",
  ERC20InvalidSender: () => "Test dollars can't be sent from that address.",
  ERC20InvalidSpender: () => "That address can't be approved to spend test dollars.",
  SafeERC20FailedOperation: () => "The stablecoin refused the transfer.",
  FailedDeployment: () => "The new lease couldn't be created. Try again.",
  InsufficientBalance: () => "The factory doesn't hold enough to do this.",
  InvalidInitialization: () => "This lease is already set up.",
  NotInitializing: () => "This lease can only be set up by the factory.",
  ReentrancyGuardReentrantCall: () => "Another call to this lease is still running. Try again in a moment.",
  SafeCastOverflowedUintDowncast: () => "An amount is too large for the contract to store.",
};

export function revertMessage(name: string, args: Args = []): string {
  const message = REVERT_MESSAGES[name];
  return message ? message(args) : `The contract refused this (${name}).`;
}
