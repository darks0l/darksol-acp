// Receipt verification — validate x402 payment receipts with cryptographic proofs
const { ethers } = require('ethers');

const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_CHAIN_ID = 8453;
const TRANSFER_EVENT_TOPIC = ethers.id('Transfer(address,address,uint256)');

function createReceipt(params) {
  const { txHash, from, to, amount, asset, chainId, blockNumber, timestamp, service, jobId } = params;

  if (!txHash || !from || !to || !amount) {
    throw new Error('Receipt requires txHash, from, to, and amount');
  }

  const receipt = {
    version: '1.0.0',
    txHash,
    from: from.toLowerCase(),
    to: to.toLowerCase(),
    amount: amount.toString(),
    asset: asset || USDC_BASE,
    chainId: chainId || BASE_CHAIN_ID,
    blockNumber: blockNumber || null,
    timestamp: timestamp || new Date().toISOString(),
    service: service || null,
    jobId: jobId || null,
  };

  receipt.receiptHash = ethers.keccak256(
    ethers.toUtf8Bytes(JSON.stringify({
      txHash: receipt.txHash,
      from: receipt.from,
      to: receipt.to,
      amount: receipt.amount,
      asset: receipt.asset,
      chainId: receipt.chainId,
    }))
  );

  return receipt;
}

async function verifyReceipt(receipt, provider) {
  const result = {
    valid: false,
    receipt,
    checks: {
      txExists: false,
      txConfirmed: false,
      correctRecipient: false,
      correctAmount: false,
      correctAsset: false,
      receiptHashMatch: false,
    },
    blockConfirmations: 0,
    error: null,
  };

  try {
    const txReceipt = await provider.getTransactionReceipt(receipt.txHash);
    if (!txReceipt) {
      result.error = 'Transaction not found on chain';
      return result;
    }

    result.checks.txExists = true;
    const currentBlock = await provider.getBlockNumber();
    result.blockConfirmations = currentBlock - txReceipt.blockNumber;
    result.checks.txConfirmed = txReceipt.status === 1 && result.blockConfirmations >= 1;

    const transferLogs = txReceipt.logs.filter(
      log => log.topics[0] === TRANSFER_EVENT_TOPIC &&
             log.address.toLowerCase() === receipt.asset.toLowerCase()
    );

    for (const log of transferLogs) {
      const to = ethers.getAddress('0x' + log.topics[2].slice(26));
      const amount = BigInt(log.data);

      if (to.toLowerCase() === receipt.to.toLowerCase()) {
        result.checks.correctRecipient = true;
        result.checks.correctAsset = true;

        if (amount.toString() === receipt.amount || amount >= BigInt(receipt.amount)) {
          result.checks.correctAmount = true;
        }
      }
    }

    const expectedHash = ethers.keccak256(
      ethers.toUtf8Bytes(JSON.stringify({
        txHash: receipt.txHash,
        from: receipt.from,
        to: receipt.to,
        amount: receipt.amount,
        asset: receipt.asset,
        chainId: receipt.chainId,
      }))
    );
    result.checks.receiptHashMatch = expectedHash === receipt.receiptHash;
    result.valid = Object.values(result.checks).every(c => c === true);
  } catch (err) {
    result.error = err.message;
  }

  return result;
}

async function signReceipt(receipt, privateKey) {
  const wallet = new ethers.Wallet(privateKey);
  const message = receipt.receiptHash;
  const signature = await wallet.signMessage(ethers.getBytes(message));

  return {
    ...receipt,
    attestation: {
      signer: wallet.address,
      signature,
      signedAt: new Date().toISOString(),
    },
  };
}

function verifyReceiptSignature(receipt) {
  if (!receipt.attestation || !receipt.attestation.signature) {
    return { valid: false, error: 'No attestation found on receipt' };
  }

  try {
    const recovered = ethers.verifyMessage(
      ethers.getBytes(receipt.receiptHash),
      receipt.attestation.signature
    );

    return {
      valid: recovered.toLowerCase() === receipt.attestation.signer.toLowerCase(),
      recoveredAddress: recovered,
      expectedAddress: receipt.attestation.signer,
    };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

module.exports = {
  createReceipt,
  verifyReceipt,
  signReceipt,
  verifyReceiptSignature,
  TRANSFER_EVENT_TOPIC,
};
