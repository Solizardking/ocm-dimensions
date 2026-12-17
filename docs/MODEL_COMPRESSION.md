# CLAWD OCM-C / BitSOLfs compression pilot

OCM Dimensions already uses shared on-chain libraries, recursion and gzip
to reduce artwork size. OCM-C applies the same general principle to
opaque binary artifacts, while keeping byte identity separate from inference.

This is a new local streaming container, not a Bitcoin inscription format
or a Solana program. It uses standard codecs rather than inventing a
proprietary codec. It never downloads models, executes weights or scripts,
opens a wallet, signs, broadcasts, or distributes content.

## Quickstart

Requires Node.js 18+ API compatibility; dependency-free. Local tests and
benchmark in this contribution used Node 24. A separate Node 18 replay
and large real-model evaluation remain release gates.

    npm run --silent model -- receipt ./model.gguf --out ./independent-source.receipt.json
    npm run --silent compress:model -- pack ./model.gguf ./model-pack
    npm run --silent compress:model -- restore ./model-pack ./restored.gguf --receipt ./independent-source.receipt.json
    npm run --silent model -- verify ./restored.gguf ./independent-source.receipt.json
    npm run test:compression
    npm run benchmark:compression

Use a receipt from a source you independently trust, not merely a receipt
downloaded with the compressed package. The emitted source-receipt.json
is a convenience copy, not independent provenance.

Optional packing flags:

- `--profile fast`: raw or gzip (level 6).
- `--profile model` (default): also try Brotli (quality 5) and reversible
  four-byte lane shuffle followed by Brotli. Shuffle may expose redundancy in
  numeric data; it is not specific to any GGUF tensor format and never quantizes.
- `--block-bytes N`: power of two, 64 KiB through 4 MiB (default 4 MiB).

Each block uses the shortest candidate; ties keep the earlier candidate,
starting with raw. Every chosen block is decoded and compared before it
is appended. A hash of the original whole file and of the packed payload
is computed incrementally. The CLI prints actual payload bytes, descriptor
bytes, measured savings, codec counts, and payload shard/account estimates.
When the compressed payload plus descriptor is not smaller than the original
plus its receipt, the recommendation is to store the original instead.
No fees, network availability, rights, or actual publication are checked.

The format accepts any nonempty regular file up to 64 GiB; the bound is a
local configuration policy, not a tested maximum or blockchain capacity.
Memory scales with block size and codec workspaces, not the whole model.
The 17 MiB regression crosses the older 16 MiB local pack limit. Disk space
and processing time still scale with the file. The output directory must
be new. Restore requires disk space for a complete original and a filesystem
supporting hard links; it uses a same-directory private temporary file and
publishes a verified output without overwriting.

## Format: OCMC0001

The package directory contains:

- `payload.ocmc`: header and ordered binary frames
- `manifest.json`: protocol, original pin, packed pin, block size, profile,
  and frame counts
- `source-receipt.json`: convenience copy of the existing OCM v1 original
  receipt

All integers in the binary payload are little-endian.

| Header offset | Bytes | Field |
| --- | ---: | --- |
| 0 | 8 | ASCII OCMC0001 |
| 8 | 4 | block size (u32) |
| 12 | 8 | original byte length (u64) |

Each frame has a 41-byte header followed by exactly storedLength bytes:

| Frame offset | Bytes | Field |
| --- | ---: | --- |
| 0 | 1 | codec: 0 raw, 1 gzip, 2 Brotli, 3 shuffle4+Brotli |
| 1 | 4 | rawLength (u32) |
| 5 | 4 | storedLength (u32) |
| 9 | 32 | SHA-256 of original block |
| 41 | storedLength | encoded bytes |

For shuffle4, split complete four-byte groups into four contiguous byte
lanes in order 0,1,2,3; append any unfinished group unchanged. Reverse
after Brotli decompression. The final raw block can be partial. The number
of frames is ceil(originalLength / blockSize), encoded lengths cannot
exceed rawLength, and there is no trailing data. Raw frames must have
equal lengths. Every block, header, packed file hash, original pin and frame
count is verified on restore. Codec decompression is limited to the expected
raw block length. The JSON descriptor is capped at 16 KiB. This is content
integrity relative to trusted pins, not chain provenance, inference safety,
proof of rights or formal verification.

## BitSOLfs integration

Preserve two independent identities:
1. original artifact size + SHA-256 + original hybrid torrent infohashes;
2. compressed payload size + SHA-256 and exact compression descriptor hash.

When compression actually saves space:
- after rights and independent review, treat payload.ocmc as an opaque binary
  input to the existing bounded BitSOLfs chunker and its local manifest.
  For a Signet publication use BitSOLvm's reviewed inscription transport,
  not a substitute OCM manifest. Existing loaders may require GGUF-specific
  adaptation to carry an opaque compressed file: test this before publication.
- preserve the exact OCM-C descriptor bytes and their SHA-256 separately,
  pin the original receipt independently, and account for both storage
  costs. The existing BitSOLfs v1 manifest remains a storage representation
  manifest; the OCM-C descriptor is a decode and identity bridge.
- after authorized testnet storage, independently reconstruct the compressed
  bytes, verify the packed pin and descriptor pin, decode into a new
  directory using the trusted original receipt, and verify the original
  via ONCHAIN AI MAGNETS' existing service/payload-admission.mjs. Only the
  restored original can match its existing magnet; the packed archive has
  a different torrent identity.
- the current BitSOLfs packer and admission checker are bounded research
  implementations, not yet an end-to-end 64 GiB transport. Large models
  require a separately reviewed streaming BitSOLfs transport.
- serve the restored original as a web seed only after the chain evidence,
  integrity, redistribution rights, availability, and gateway review gates.
  No chain or gateway write is implemented here.

If raw is recommended, use existing original-file transport without this
compressed container; do not make an already compressed payload larger
just to force the new format. Counts in the CLI use the current BitSOLfs
256 KiB / 10 MiB payload geometries and report descriptor/receipt bytes
separately. They are lower bounds: account headers, chunk manifests,
inscription transaction overhead, chain limits, finality and fees are
not included. Query actual network rules and storage deposit at rehearsal.

## Local interoperability rehearsal

With a separately reviewed, local checkout of the public ONCHAIN AI MAGNETS
repository containing the BitSOLfs and payload-admission modules:

    npm run rehearse:bitsolfs -- ../onchainai-magnets

The script generates an owned synthetic 1,185,376-byte GGUF-shaped file,
computes its hybrid torrent identity using the existing magnet code, packs
it, then uses the actual BitSOLfs modules to chunk and recover the
compressed payload from both **local** shard layouts. Each recovery is
decoded and passed to the existing payload-admission checker. The result
must match the original byte length, SHA-256, BTIH and BTMH. No synthetic
weights are valid models. This is offline interoperability, not on-chain
recovery. The local checkout is executable code; use only a trusted copy.

## Benchmark and scope

`npm run benchmark:compression` generates and restores three deterministic
synthetic data sets, each 1,185,376 bytes, without fetching models. One
contains repeated text, one contains two repetitive numeric byte lanes,
and one is high entropy. Compare with single-stream gzip level 9.
The benchmark is not a claims test on stories260K, HAUHAU, or the Lean prover.
Ratios vary with model format, quantization, block geometry and runtime
version; independently measure the exact license-cleared source bytes.

Lossless compression cannot guarantee useful savings on arbitrary data.
Already quantized GGUF or encrypted/compressed blobs may be incompressible.

A future optional model-aware pipeline may quantize or prune using separately
reviewed tooling, compare model-specific quality and inference metrics, and
register the resulting GGUF under its own SHA-256 and magnet. Quantization
is lossy and cannot be represented as exact original restoration. A shared
base model/delta can save storage only if the exact base is independently
available and pinned; it isn't a fully on-chain model unless every required
base byte is also on chain. None of these transformations is implemented or
claimed by OCM-C v1.


## Tensor-aware experiment

See [GGUF tensor profile and pinned model benchmark](GGUF_PROFILE.md) for the additive comparative profile built on this unchanged v1 container.
