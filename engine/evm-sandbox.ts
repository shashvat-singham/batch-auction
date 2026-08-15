/**
 * A throwaway Ethereum inside the request.
 *
 * There is no testnet behind this app, no faucet, no deployed address and no wallet.
 * The compiled `BatchAuction` runtime — the exact artifact `forge build` produced — is
 * loaded into an in-process EVM, the tokens are deployed beside it, and the whole
 * auction is played out against it: fund, bid, settle, claim. The gas numbers the page
 * reports are the ones the interpreter actually charged, and the fills come back out of
 * contract storage rather than out of the interface's own arithmetic.
 */
import {createEVM, type EVM} from "@ethereumjs/evm";
import {createAddressFromString, hexToBytes, bytesToHex, type Address} from "@ethereumjs/util";
import {encodeDeployData, encodeFunctionData, decodeFunctionResult, type Abi} from "viem";
import artifacts from "../artifacts/index.json";
import type {AuctionParams, Bid} from "./clearing";

const GAS_LIMIT = 60_000_000n;
const BID_TIME = 1_000n;

export type EvmAllocation = {index: number; filled: bigint; refund: bigint};

export type EvmRun = {
  clearingTick: number;
  clearingPrice: bigint;
  allocations: EvmAllocation[];
  sellerBase: bigint;
  sellerQuote: bigint;
  gas: {
    deployAuction: bigint;
    fund: bigint;
    firstBid: bigint;
    laterBidAverage: bigint;
    settle: bigint;
    claim: bigint;
  };
  auctionBytecodeBytes: number;
};

type Artifact = {abi: Abi; bytecode: `0x${string}`};
const {BatchAuction, MockERC20} = artifacts as unknown as {BatchAuction: Artifact; MockERC20: Artifact};

const account = (n: number) => createAddressFromString("0x" + n.toString(16).padStart(40, "0"));

/** A block header stub, so `block.timestamp` can be moved past the bidding window. */
const blockAt = (timestamp: bigint) =>
  ({
    header: {
      number: 1n,
      timestamp,
      difficulty: 0n,
      prevRandao: new Uint8Array(32),
      gasLimit: GAS_LIMIT,
      baseFeePerGas: 0n,
      coinbase: account(0xfee),
      getBlobGasPrice: () => 0n
    }
  }) as never;

class Sandbox {
  constructor(private evm: EVM) {}

  static async create() {
    return new Sandbox(await createEVM());
  }

  async deploy(artifact: Artifact, args: unknown[], from: Address) {
    const data = encodeDeployData({abi: artifact.abi, bytecode: artifact.bytecode, args});
    const result = await this.evm.runCall({
      caller: from,
      data: hexToBytes(data),
      gasLimit: GAS_LIMIT,
      value: 0n,
      block: blockAt(BID_TIME)
    });
    if (result.execResult.exceptionError || !result.createdAddress) {
      throw new Error(`deployment reverted: ${result.execResult.exceptionError?.error ?? "no address"}`);
    }
    return {address: result.createdAddress, gas: result.execResult.executionGasUsed};
  }

  async send(artifact: Artifact, to: Address, fn: string, args: unknown[], from: Address, at = BID_TIME) {
    const data = encodeFunctionData({abi: artifact.abi, functionName: fn, args});
    const result = await this.evm.runCall({
      caller: from,
      to,
      data: hexToBytes(data),
      gasLimit: GAS_LIMIT,
      value: 0n,
      block: blockAt(at)
    });
    if (result.execResult.exceptionError) {
      throw new Error(`${fn} reverted: ${result.execResult.exceptionError.error}`);
    }
    const returned = bytesToHex(result.execResult.returnValue);
    return {
      gas: result.execResult.executionGasUsed,
      decode: <T>() => decodeFunctionResult({abi: artifact.abi, functionName: fn, data: returned}) as T
    };
  }
}

/** Play a whole auction against the compiled contract and report what it did. */
export async function runAuctionOnEvm(params: AuctionParams, bids: Bid[]): Promise<EvmRun> {
  const sandbox = await Sandbox.create();
  const seller = account(0x5e11e2);
  const bidderOf = (i: number) => account(0xb1d000 + i);

  const base = await sandbox.deploy(MockERC20, ["Base", "BASE", 18], seller);
  const quote = await sandbox.deploy(MockERC20, ["Quote", "USDC", 18], seller);
  const auction = await sandbox.deploy(
    BatchAuction,
    [
      base.address.toString(),
      quote.address.toString(),
      params.supply,
      params.tickSize,
      params.maxTick,
      params.reserveTick,
      3_600n
    ],
    seller
  );

  await sandbox.send(MockERC20, base.address, "mint", [seller.toString(), params.supply], seller);
  await sandbox.send(MockERC20, base.address, "approve", [auction.address.toString(), 2n ** 255n], seller);
  const funded = await sandbox.send(BatchAuction, auction.address, "fund", [], seller);

  const bidGas: bigint[] = [];
  for (const [i, bid] of bids.entries()) {
    const bidder = bidderOf(i);
    await sandbox.send(MockERC20, quote.address, "mint", [bidder.toString(), 10n ** 36n], seller);
    await sandbox.send(MockERC20, quote.address, "approve", [auction.address.toString(), 2n ** 255n], bidder);
    const placed = await sandbox.send(BatchAuction, auction.address, "bid", [bid.tick, bid.qty], bidder);
    bidGas.push(placed.gas);
  }

  const settleTime = BID_TIME + 7_200n;
  const preview = await sandbox.send(BatchAuction, auction.address, "previewClearingTick", [], seller, settleTime);
  const clearingTick = Number(preview.decode<number>());

  const settled = await sandbox.send(BatchAuction, auction.address, "settle", [clearingTick], seller, settleTime);

  const allocations: EvmAllocation[] = [];
  let claimGas = 0n;
  for (let i = 0; i < bids.length; i++) {
    const claimed = await sandbox.send(BatchAuction, auction.address, "claim", [BigInt(i)], bidderOf(i), settleTime);
    const [filled, refund] = claimed.decode<[bigint, bigint]>();
    allocations.push({index: i, filled, refund});
    claimGas += claimed.gas;
  }

  const withdrawn = await sandbox.send(
    BatchAuction,
    auction.address,
    "sellerWithdraw",
    [],
    seller,
    settleTime
  );
  const [sellerBase, sellerQuote] = withdrawn.decode<[bigint, bigint]>();

  const laterBids = bidGas.slice(1);
  return {
    clearingTick,
    clearingPrice: BigInt(clearingTick) * params.tickSize,
    allocations,
    sellerBase,
    sellerQuote,
    gas: {
      deployAuction: auction.gas,
      fund: funded.gas,
      firstBid: bidGas[0] ?? 0n,
      laterBidAverage: laterBids.length ? laterBids.reduce((a, b) => a + b, 0n) / BigInt(laterBids.length) : 0n,
      settle: settled.gas,
      claim: bids.length ? claimGas / BigInt(bids.length) : 0n
    },
    auctionBytecodeBytes: BatchAuction.bytecode.length / 2 - 1
  };
}
