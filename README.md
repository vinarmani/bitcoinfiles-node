# bitcoinfiles-node

bitcoinfiles-node is a JavaScript Library for building transactions for Bitcoin Files Protocol (BFP) on eCash (XEC).  Methods for uploading and downloading files are provided [per the BFP specification](https://github.com/simpleledger/slp-specification/blob/master/bitcoinfiles.md).  Transactions are built with [bcash](https://github.com/badger-cash/bcash).

Files uploaded to Bitcoin Cash before November 2020, when eCash split from it, are also on the eCash blockchain.

# Installation

#### For node.js
`yarn add https://github.com/vinarmani/bitcoinfiles-node.git`

Use yarn: npm does not install all the dependencies of bcash when it comes from git.

#### For browser
`yarn build` creates `dist/bitcoinfiles.min.js`, which adds the library to the page as `bitcoinfiles`. A web page can only use a node which sends CORS headers (`cors: true` in bcash's configuration). The default node does not send them.

# Network

The library talks to a [bcash](https://github.com/badger-cash/bcash) node, `https://ecash.badger.cash:8332` by default. To use your own (with `index-tx`, `index-address` and `index-slp` enabled), pass its URL as the second argument: `new Bfp('mainnet', 'http://localhost:8332')`.

# Upgrading from 0.5

Version 1.0 works on eCash instead of Bitcoin Cash, and BITBOX, BitDB and bchd are gone:
* `new Bfp(bitbox, network, bchdUrl)` is now `new Bfp(network, nodeUrl)`, and the same goes for `swp` and `network`.
* Addresses are eCash addresses (`ecash:`).
* A node cannot search the whole blockchain like BitDB did. `swp.bitdb.getSignalMetadata()` needs either the txid of a signal or the address it was sent to (the new fourth argument).
* `network.getLastUtxo()` leaves out UTXOs with SLP tokens, as using them for an upload would burn the tokens.

# Example File Download
```javascript
const Bfp = require('bitcoinfiles-node').bfp;
const bfp = new Bfp();

(async function(){
    // 1 - download file using URI
    const result = await bfp.downloadFile('bitcoinfile:7e4600323c934926369c136562f5483e3df79baf087c8dd2b0ed1aea69d5ee49');
    console.log("download complete.");

    // 2 - result includes a boolean check telling you if the file's sha256 matches the file's metadata
    if(result.passesHashCheck){
        console.log("Success: downloaded file sha256 matches file's metadata");
    }

    // 3 - do something with the file...
    const fileBuffer = result.fileBuf;
})();
```

# Example File Upload
```javascript
const crypto = require('crypto');
const Bfp = require('bitcoinfiles-node').bfp;
const bfp = new Bfp();

(async function(){
    // 1 - get a file and file metadata somehow
    const someFileBuffer = Buffer.from('aabbccddeeff', 'hex');
    const fileName = 'a test file';
    const fileExt = '.txt';

    // 2 - estimate upload cost for funding the transaction
    const uploadCost = Bfp.calculateFileUploadCost(someFileBuffer.length, {
        msgType: 1,
        chunkCount: 1,
        fileName: fileName,
        fileExt: fileExt,
        fileSize: someFileBuffer.length,
        fileSha256Hex: crypto.createHash('sha256').update(someFileBuffer).digest('hex'),
        prevFileSha256Hex: null,
        fileUri: null,
        chunkData: null  // chunk not needed for cost estimate stage
    });
    console.log('upload cost in satoshis (0.01 XEC): ', uploadCost);

    // 3 - Make sure this address is funded with a UTXO of at least the uploadCost
    const fundingAddress = 'ecash:qqgvrkm0xpmwqgyhfm65qxv70tjtwma6lg0z2zjkrt';
    const fundingWif = 'KzcuA9xnDRrb9cPh29N7EQbBhQQLMWtcrDwKbEMoahmwBNACNRfa';
    const fundingUtxo = await bfp.network.getLastUtxoWithRetry(fundingAddress);
    if(!fundingUtxo.satoshis || fundingUtxo.satoshis < uploadCost)
        throw new Error('Insufficient funds in '+fundingAddress+'. Needed: '+uploadCost);

    // 4 - upload the file
    const fileId = await bfp.uploadFile(fundingUtxo, fundingAddress, fundingWif, someFileBuffer, fileName, fileExt);
    console.log('fileId: ', fileId);
})();
```

# Get File Metadata

```javascript
const Bfp = require('bitcoinfiles-node').bfp;
const bfp = new Bfp();

(async function(){
    const metadata = await bfp.bitdb.getFileMetadata('dc76c5bd116fd61713c5b454b393212e33a1b2a8c926dcc40261f955d59b8e90');
    console.log('metadata: ', metadata);
})();

// metadata :
// { timestamp: '2018-09-29 21:24',
//   chunks: '02',
//   filename: 'tes158',
//   fileext: '.json',
//   size: '017a',
//   sha256: '018321383bf2672befe28629d1e159af812260268a8aa77bbd4ec27489d65b58',
//   prev_sha256: '',
//   ext_uri: '',
//   URI: 'bitcoinfile:dc76c5bd116fd61713c5b454b393212e33a1b2a8c926dcc40261f955d59b8e90' }
```

# Development

`yarn install`, then `yarn test`. The tests run against an in-memory node which verifies every transaction.
