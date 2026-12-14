const { test, describe, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const TX = require('bcash/lib/primitives/tx');
const { bfp: Bfp, swp: Swp, network: Network, utils } = require('..');
const Ecash = require('../lib/ecash');
const FakeNode = require('./fake-node');
const chain = require('./fixtures/chain.json');
// Output of version 0.5.4 (built on bitbox-sdk) for the calls below
const reference = require('./fixtures/bch-reference.json');

const WIF = 'L2UzaFZxz6ATgo4zTiNXmR9ioHbtdcyhG89cLdSZGFwdMamDV14u';
const ADDRESS = 'ecash:qpjvzz50gscheeh0fk6mnpr70zrf8lzccunyg4yehk';
const ADDRESS2 = 'ecash:qqcrlpjfkjwaep56c42fnlhj3uancz8wsg6uwkf6v4';
const PUBKEY = '039ba933cc8a2a356c865312a419851d68f708143e2f566accd2ac705248c86786';
const JSON_FILE = 'bitcoinfile:dc76c5bd116fd61713c5b454b393212e33a1b2a8c926dcc40261f955d59b8e90';

const utxo = () => ({ txid: 'ab'.repeat(32), vout: 3, satoshis: 100000 });
const file = size => Buffer.from(Array.from({ length: size }, (_, i) => (i * 7) & 255));
const summary = tx => ({
    version: tx.version,
    outs: tx.outputs.map(output => [output.value, output.script.toRaw().toString('hex')])
});

// Replaces broadcasting, to see the transactions themselves
function capture(lib) {
    const sent = [];
    lib.network.sendTxWithRetry = async hex => {
        const tx = TX.fromRaw(hex, 'hex');
        sent.push(summary(tx));
        return tx.txid();
    };
    return sent;
}

let node, bfp, swp;

before(async () => {
    mock.method(console, 'log', () => {});
    node = await new FakeNode().start();
    node.load(chain);
    bfp = new Bfp('mainnet', node.url);
    swp = new Swp('mainnet', node.url);
});

after(() => node.stop());

describe('transactions are the same as before the move to bcash', () => {
    for (const [size, expected] of Object.entries(reference.files)) {
        test(`uploadFile of ${size} bytes`, async () => {
            const lib = new Bfp('mainnet', node.url);
            const sent = capture(lib);
            await lib.uploadFile(utxo(), ADDRESS, WIF, file(Number(size)), 'name', '.bin',
                null, null, ADDRESS2, null, null, null, null, 0);
            assert.deepEqual(sent, expected.txs);
            assert.equal(Bfp.calculateFileUploadCost(Number(size), {
                msgType: 1, chunkCount: 1, fileName: 'name', fileExt: '.bin',
                fileSize: Number(size), fileSha256Hex: 'cd'.repeat(32)
            }), expected.cost);
        });
    }

    test('uploadFileHashOnly', async () => {
        const lib = new Bfp('mainnet', node.url);
        const sent = capture(lib);
        await lib.uploadFileHashOnly(utxo(), ADDRESS, WIF, file(50), 'name', '.bin', null, 'https://x.y');
        assert.deepEqual(sent, reference.hashOnly);
    });

    test('buildFundingTx', () => {
        const tx = bfp.buildFundingTx({
            outputAddress: ADDRESS2,
            input_utxos: [{ ...utxo(), wif: WIF }, { ...utxo(), vout: 4, wif: WIF }]
        });
        assert.deepEqual(summary(tx), reference.funding);
    });

    test('uploadSignal', async () => {
        const lib = new Swp('mainnet', node.url);
        const sent = capture(lib);
        await lib.uploadSignal(1, utxo(), ADDRESS, WIF, {
            buyOrSell: 'SELL', tokenId: '11'.repeat(32), rate: 600, reserve: true,
            minSatsToExchange: 1000, exactUtxos: true
        });
        assert.deepEqual(sent.splice(0), reference.exchange);
        await lib.uploadSignal(2, utxo(), ADDRESS, WIF, {
            oracleBfp: '33'.repeat(32), contractTermsIndex: 0, contractPartyIndex: 1,
            compilerId: 'jeton', compilerVersion: 'escrow', pubKey: PUBKEY,
            appendedScriptPubKey: '76a91410c1db6f3076e020974ef540199e7ae4b76fbafa88ac', appendedSats: 1000
        });
        assert.deepEqual(sent, reference.escrow);
    });
});

describe('files', () => {
    test('downloads a file from the real chain', async () => {
        const progress = [];
        const { passesHashCheck, fileBuf } = await bfp.downloadFile(JSON_FILE, p => progress.push(p));
        assert.equal(passesHashCheck, true);
        assert.equal(fileBuf.length, 378);
        assert.match(fileBuf.toString(), /^\{\s+"v": 1/);
        assert.ok(progress.length > 0);
    });

    test('gets the metadata of a file from the real chain', async () => {
        assert.deepEqual(await bfp.bitdb.getFileMetadata(JSON_FILE), {
            timestamp: '2018-09-29 21:24',
            chunks: '02',
            filename: 'tes158',
            fileext: '.json',
            size: '017a',
            sha256: '018321383bf2672befe28629d1e159af812260268a8aa77bbd4ec27489d65b58',
            prev_sha256: '',
            ext_uri: '',
            URI: JSON_FILE
        });
    });

    for (const size of [1, 50, 220, 221, 440, 700, 4000]) {
        test(`uploads ${size} bytes and downloads them again`, async () => {
            const data = file(size);
            const funding = node.fund(ADDRESS, 100000);
            const uri = await bfp.uploadFile(funding, ADDRESS, WIF, data, 'name', '.bin',
                null, null, ADDRESS2, null, null, null, null, 0);
            const result = await bfp.downloadFile(uri);
            assert.equal(result.passesHashCheck, true);
            assert.deepEqual(result.fileBuf, data);
            const metadata = await bfp.bitdb.getFileMetadata(uri);
            assert.equal(metadata.timestamp, null);
            assert.equal(metadata.filename, 'name');
        });
    }

    // With a single chunk, the second transaction used to spend the wrong output
    test('uploads one chunk which needs its own transaction, whatever the funding output', async () => {
        const data = file(200);
        const uri = await bfp.uploadFile(node.fund(ADDRESS, 100000), ADDRESS, WIF, data, 'name', '.bin',
            null, null, null, null, null, null, null, 0);
        assert.deepEqual((await bfp.downloadFile(uri)).fileBuf, data);
    });

    // A chunk holding one byte from 1 to 16 used to be lost, as it reads like OP_1 to OP_16
    test('keeps a last chunk of one small byte', async () => {
        const data = Buffer.concat([file(220), Buffer.from([5])]);
        const uri = await bfp.uploadFile(node.fund(ADDRESS, 100000), ADDRESS, WIF, data, 'name', '.bin',
            null, null, null, null, null, null, null, 0);
        const result = await bfp.downloadFile(uri);
        assert.equal(result.passesHashCheck, true);
        assert.deepEqual(result.fileBuf, data);
    });

    test('the estimated cost is enough for the upload', async () => {
        for (const size of [50, 221, 700]) {
            const data = file(size);
            const cost = Bfp.calculateFileUploadCost(size, {
                msgType: 1, chunkCount: 1, fileName: 'name', fileExt: '.bin',
                fileSize: size, fileSha256Hex: 'cd'.repeat(32)
            });
            await bfp.uploadFile(node.fund(ADDRESS, cost), ADDRESS, WIF, data, 'name', '.bin',
                null, null, null, null, null, null, null, 0);
        }
    });

    test('uploads only the hash of a folder and reports progress', async () => {
        const calls = [];
        const uri = await bfp.uploadFolderHashOnly(node.fund(ADDRESS, 10000), ADDRESS, WIF, file(50),
            'folder', null, 'ee'.repeat(32), 'https://x.y', null,
            p => calls.push(['sign', p]), () => calls.push(['signed']),
            p => calls.push(['upload', p]), id => calls.push(['uploaded', id]));
        assert.deepEqual(calls, [['sign', 100], ['signed'], ['upload', 0], ['upload', 100], ['uploaded', uri]]);
    });

    test('rejects what is not a file', async () => {
        await assert.rejects(bfp.downloadFile('bitcoinfile:' + 'ff'.repeat(32)), /Transaction not found/);
        await assert.rejects(bfp.bitdb.getFileMetadata('ff'.repeat(32)), /File not found/);
        assert.throws(() => bfp.parsebfpDataOpReturn('76a914'), /Not an OP_RETURN/);
        assert.throws(() => bfp.parsebfpDataOpReturn('6a'), /no data/);
        assert.throws(() => bfp.parsebfpDataOpReturn('6a04000000000101'), /Not a BFP OP_RETURN/);
        assert.throws(() => bfp.parsebfpDataOpReturn('6a04424650000102'), /Not a BFP file/);
    });

    test('rejects OP_RETURN data which does not fit', () => {
        assert.throws(() => Bfp.buildDataChunkOpReturn(file(221)), /Script too long/);
        assert.throws(() => Bfp.buildMetadataOpReturn({ msgType: 1, chunkCount: 1, fileSize: 1, fileSha256Hex: 'xx' }), /File hash/);
        assert.throws(() => utils.getPushDataOpcode(file(256)), /too large/);
    });
});

describe('signals', () => {
    // Such transactions exist on the chain, and anyone can send one to an address
    test('which are incomplete do not hide the others', async () => {
        const address = 'ecash:qpnxvenxvenxvenxvenxvenxvenxvenxvcdl9psh2y';
        await swp.network.sendTx(Ecash.toHex(Ecash.buildTx([{ ...node.fund(ADDRESS, 10000), wif: WIF }], [
            { script: Buffer.from('6a045357500001010101' + '20' + '11'.repeat(32), 'hex'), value: 0 },
            { address, value: 5000 }
        ], 'mainnet')));
        const uri = await swp.uploadSignal(1, node.fund(ADDRESS, 10000), ADDRESS, WIF, { buyOrSell: 'BUY', tokenId: '44'.repeat(32), rate: 1 }, address);
        assert.deepEqual((await swp.bitdb.getSignalMetadata(1, null, null, address)).map(s => s.URI), [uri]);
    });

    test('are found by txid and by address', async () => {
        const exchange = {
            buyOrSell: 'sell', tokenId: '11'.repeat(32), rate: 600, reserve: true,
            minSatsToExchange: 1000, exactUtxos: false
        };
        const first = await swp.uploadSignal(1, node.fund(ADDRESS, 10000), ADDRESS, WIF, exchange, ADDRESS2);
        const second = await swp.uploadSignal(1, node.fund(ADDRESS, 10000), ADDRESS, WIF,
            { ...exchange, tokenId: '22'.repeat(32) }, ADDRESS2);

        const signal = await swp.bitdb.getSignalMetadata(1, first);
        assert.deepEqual(signal, {
            timestamp: 'unconfirmed', tokenId: '11'.repeat(32), buyOrSell: 'SELL', rate: 600,
            reserves: true, exactUtxos: false, minSatsToExchange: 1000, URI: first
        });

        const uris = async (...args) => (await swp.bitdb.getSignalMetadata(1, null, ...args)).map(s => s.URI);
        assert.deepEqual(await uris(null, ADDRESS2), [first, second]);
        assert.deepEqual(await uris('22'.repeat(32), ADDRESS2), [second]);
        await assert.rejects(uris('33'.repeat(32), ADDRESS2), /File not found/);
        await assert.rejects(uris('11'.repeat(32)), /address is required/);
        await assert.rejects(swp.bitdb.getSignalMetadata(2, first), /File not found/);
    });

    test('for escrow are read back', async () => {
        const uri = await swp.uploadSignal(2, node.fund(ADDRESS, 10000), ADDRESS, WIF, {
            oracleBfp: '33'.repeat(32), contractTermsIndex: 0, contractPartyIndex: 1,
            compilerId: 'jeton', compilerVersion: 'escrow', pubKey: PUBKEY, appendedSats: 1000
        });
        const signal = await swp.bitdb.getSignalMetadata(2, uri);
        assert.equal(signal.oracleBfp, 'bitcoinfiles:' + '33'.repeat(32));
        assert.equal(signal.contractPartyIndex, 1);
        assert.equal(signal.pubKey, PUBKEY);
        assert.equal(signal.appendedSats, 1000);
    });

    test('are found beyond the first page of transactions', async () => {
        const address = 'ecash:pqcnzvf3xycnzvf3xycnzvf3xycnzvf3xy6cat5ste';
        for (let i = 0; i < 120; i++)
            node.fund(address, 1000 + i);
        const uri = await swp.uploadSignal(1, node.fund(ADDRESS, 10000), ADDRESS, WIF,
            { buyOrSell: 'BUY', tokenId: '44'.repeat(32), rate: 1 }, address);
        const found = await swp.bitdb.getSignalMetadata(1, null, null, address);
        assert.deepEqual(found.map(s => s.URI), [uri]);
    });
});

describe('network', () => {
    const fresh = 'ecash:qqeryv3jxgeryv3jxgeryv3jxgeryv3jxgqslszflx';

    test('gets the most recent UTXO, leaving SLP tokens alone', async () => {
        const network = new Network('mainnet', node.url);
        assert.deepEqual(await network.getLastUtxo(fresh), { utxos: [] });

        node.fund(fresh, 1000, { height: 800000 });
        const recent = node.fund(fresh, 2000, { height: 899999 });
        const token = node.fund(fresh, 546, { height: -1, slp: { tokenId: '11'.repeat(32), value: '5' } });

        assert.deepEqual(await network.getLastUtxoWithRetry(fresh), { ...recent, height: 899999, confirmations: 2 });
        const utxos = await network.getUtxos(fresh);
        assert.equal(utxos.length, 3);
        assert.equal(utxos[0].txid, token.txid);
        assert.equal(utxos[0].confirmations, 0);
        assert.equal(utxos[0].slp.value, '5');
    });

    test('accepts only eCash addresses', async () => {
        const network = new Network('mainnet', node.url);
        for (const address of ['bitcoincash:qpjvzz50gscheeh0fk6mnpr70zrf8lzccu2fu7lr3p', 'nonsense'])
            await assert.rejects(network.getUtxos(address), /Not a valid eCash address/);
    });

    test('reports a rejected transaction', async () => {
        const spent = node.fund(ADDRESS, 10000);
        await bfp.uploadFileHashOnly(spent, ADDRESS, WIF, file(50));
        await assert.rejects(bfp.uploadFileHashOnly(spent, ADDRESS, WIF, file(51)), /inputs-spent/);
    });

    test('calls back when a payment arrives', async () => {
        const network = new Network('mainnet', node.url);
        const address = 'ecash:qqenxvenxvenxvenxvenxvenxvenxvenxv28q7ljhk';
        const payment = node.fund(address, 5000, { height: -1 });
        const utxo = await new Promise(resolve => network.monitorForPayment(address, 5000, resolve));
        assert.equal(utxo.txid, payment.txid);
    });

    test('gets transaction details', async () => {
        const network = new Network('mainnet', node.url);
        const txid = JSON_FILE.replace('bitcoinfile:', '');
        assert.equal((await network.getTransactionDetailsWithRetry(txid)).hash, txid);
        await assert.rejects(network.getTransactionDetailsWithRetry('ff'.repeat(32), 1), /Could not get/);
    });
});
