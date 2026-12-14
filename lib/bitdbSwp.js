const Ecash = require('./ecash');

const SWP_LOKAD_ID = '53575000';
const PAGE_SIZE = 100; // most transactions a node returns per request

const hex = buf => buf.toString('hex');
const utf8 = buf => buf.toString('utf8');
const int = buf => parseInt(buf.toString('hex'), 16);
const bool = buf => int(buf) === 1;

// Fields after the lokad id, message class and message type
const SIGNALS = {
    // Signal / Exchange
    1: ([tokenId, buyOrSell, rate, reserves, exactUtxos, minSatsToExchange]) => ({
        tokenId: hex(tokenId),
        buyOrSell: utf8(buyOrSell),
        rate: int(rate),
        reserves: bool(reserves),
        exactUtxos: bool(exactUtxos),
        minSatsToExchange: int(minSatsToExchange)
    }),
    // Signal / Escrow
    2: ([oracleBfp, contractTermsIndex, contractPartyIndex, compilerId, compilerVersion, pubKey, appendedScriptPubKey, appendedSats]) => ({
        oracleBfp: 'bitcoinfiles:' + hex(oracleBfp),
        contractTermsIndex: int(contractTermsIndex),
        contractPartyIndex: int(contractPartyIndex),
        compilerId: utf8(compilerId),
        CompilerVersion: utf8(compilerVersion),
        pubKey: hex(pubKey),
        appendedScriptPubKey: hex(appendedScriptPubKey),
        appendedSats: int(appendedSats)
    })
};

module.exports = class BfpBitdb {

    constructor(client) {
        this.client = client;
    }

    // Finds one signal by its txid, or the signals sent to an address
    // (optionally only those for a token or oracle id)
    async getSignalMetadata(msgType, txid=null, tokenOrOracleId=null, address=null) {
        const metadata = await this.getMetadata(1, msgType, SIGNALS[msgType], txid, address,
            fields => !tokenOrOracleId || hex(fields[0]) === tokenOrOracleId);
        return txid ? metadata[0] : metadata;
    }

    async getMetadata(msgClass, msgType, parse, txid, address, filter) {
        let txs;
        if(txid) {
            const tx = await this.client.getTX(txid.replace('swap:', ''));
            txs = tx ? [tx] : [];
        } else if(address) {
            txs = await this.getAddressTxs(address);
        } else {
            // Unlike BitDB, a node cannot search the OP_RETURN data of the whole chain
            throw new Error('A txid or an address is required');
        }

        const list = [];
        for(const tx of txs) {
            try {
                const data = Ecash.parseOpReturn(tx.outputs[0].script);
                if(data.length < 4
                    || hex(data[0]) !== SWP_LOKAD_ID
                    || int(data[1]) !== msgClass
                    || int(data[2]) !== msgType)
                    continue;
                const fields = data.slice(3);
                if(!filter(fields))
                    continue;
                list.push({
                    timestamp: Ecash.formatTime(tx) || 'unconfirmed',
                    ...parse(fields),
                    URI: 'swap:' + tx.hash
                });
            } catch(e) {
                continue; // not an OP_RETURN, or fields are missing
            }
        }

        if(list.length === 0)
            throw new Error('File not found');
        return list;
    }

    // Transactions with an output to an address
    async getAddressTxs(address) {
        const txs = [];
        let page;
        do {
            const query = { limit: PAGE_SIZE };
            if(page)
                query.after = page[page.length - 1].hash;
            page = await this.client.get('/tx/address/' + address, query);
            txs.push(...page);
        } while(page.length === PAGE_SIZE);
        // The address may have been given without its prefix
        const hash = str => str.split(':').pop();
        return txs.filter(tx => tx.outputs.some(output => output.address && hash(output.address) === hash(address)));
    }
}
