# OCM-C tensor-aware GGUF profile (research)

This additive experiment extends the merged OCM-C v1 lossless compressor
without changing its existing wire format. It compares opaque v1 compression
with a reversible, tensor-block-aware byte-lane transform followed by the
same v1 compression. No numeric parameters are changed, rounded, pruned or
quantized. The intermediate is storage data, not a runnable GGUF model.

## Real model benchmark

Run against your existing, locally acquired model files. No model is included
or downloaded by the tool.

    npm run --silent benchmark:pinned -- --list
    npm run --silent benchmark:pinned -- stories260k /path/to/stories260K.gguf
    npm run --silent benchmark:pinned -- lean-prover-q4 /path/to/prover-q4_k_m.gguf /path/to/scratch
    npm run --silent benchmark:pinned -- hauhau /path/to/hauhau.gguf /path/to/scratch

The targets are exact public source revision/byte-length/SHA-256 pins from
[BitSOLvm model-inscription plan](https://github.com/Solizardking/bitSOLvm/blob/main/docs/MODEL-INSCRIPTION.md)
and the [ONCHAIN AI MAGNETS catalog](https://github.com/Solizardking/onchainai-magnets/blob/main/catalog/catalog.json).
The script checks local byte count and whole-file SHA-256 before any profile
work, then creates an independent expected receipt from the pinned values.
A different conversion or revision must not silently pass as that target.
The public pins are not redistribution clearance, independent on-chain
evidence, or approval to run a model.

For another file, supply an independently trusted OCM source receipt:

    npm run --silent gguf:profile -- inspect /path/to/model.gguf
    npm run --silent gguf:profile -- benchmark /path/to/model.gguf --receipt /path/to/model.receipt.json
    npm run --silent gguf:profile -- pack /path/to/model.gguf ./new-profile --receipt /path/to/model.receipt.json
    npm run --silent gguf:profile -- restore ./new-profile ./restored.gguf --receipt /path/to/model.receipt.json

The benchmark deletes its scratch packages afterward; pack retains the smaller
profile. Both candidates are decoded and compared against the original hash
before the selection. A separate receipt is required for restore.
This is CPU- and disk-intensive: allow at least ~5 times the source file size
of free scratch space plus filesystem overhead, and do not run the large
targets if resources are insufficient. The optional scratch parent for the
pinned benchmark must already exist. No full 64 GiB run or Node 18 replay
is claimed; initial tests used Node 24.

## Supported bounded structure

- Little-endian GGUF v3, tensor count 1..100,000, at most 100,000 KV entries,
  metadata/header inspection capped at 32 MiB, scalar and string values and
  bounded arrays (no nested arrays, at most 1,000,000 elements per array).
- General alignment defaults to 32; supported explicit powers of two
  are 8..4096. Tensor dimensions 1..4; tensors must fit, not overlap,
  and have aligned relative offsets and complete blocks per row.
- F32, F16, BF16, integer/f64, Q4_0/Q4_1, Q5_0/Q5_1, Q8_0/Q8_1,
  Q2_K..Q8_K, and the explicitly tabled IQ1/IQ2/IQ3/IQ4 variants.
  Unknown types, versions, malformed headers or unsupported metadata
  fail closed; use the existing opaque OCM-C v1 CLI instead. Not all
  GGUF variants or models are necessarily supported.
- Geometry references: [GGUF specification](https://github.com/ggml-org/ggml/blob/master/docs/gguf.md),
  [GGML type IDs](https://github.com/ggml-org/ggml/blob/master/include/ggml.h),
  [encoded quantization block layouts](https://github.com/ggml-org/ggml/blob/master/src/ggml-common.h).

A structural parser is not full GGUF semantic validation and says nothing
about inference correctness, architecture compatibility or safety.

## Reversible profile

For each known tensor, align a group to an integer count of its encoded
blocks, up to 1 MiB. For a group of n blocks with encoded width w bytes, move
the byte at index i*w+j to index j*n+i for i in [0,n), j in [0,w).
The inverse copies from j*n+i back to i*w+j. Header, metadata, padding,
tensor gaps, and trailing bytes are passed through unchanged. The final
group consists of complete blocks and can have fewer than the maximum.
Both passes parse the same header. The outer profile commits to its
intermediate bytes and the SHA-256 of the inner v1 descriptor.

The selected package has:
- payload.ocmc, manifest.json, source-receipt.json from existing OCM-C v1;
- gguf-profile.json, an outer descriptor with mode, original and
  intermediate pins, and inner manifest SHA-256.

The inner source receipt refers to the intermediate in tensor-lanes mode;
it MUST NOT be used as the original model's trusted pin. Use the external
original receipt. Final publication of a restored file uses an exclusive
hard link after exact verification. The profile does not overwrite files.

The comparison uses both candidates' payload plus inner and outer
descriptors (no blockchain-specific metadata or fees). The baseline in the
report is opaque v1 inside this same wrapper. When the transformed candidate
is not strictly smaller, the opaque candidate wins. When even the winner
does not save bytes relative to the raw file and receipt, recommend the
original file. If the original mode wins, standalone OCM-C v1 may be more
compact than the wrapper. The report gives payload-only BTC/SOL shard counts;
actual transaction/account overhead is additional.

## Synthetic result and boundaries

Initial fixture: 1,260,331 bytes containing 70,000 synthetic Q4_0 blocks
(repeated scale bytes and deterministic random nibble bytes), a small F32
tensor, metadata array, gaps and trailer. On Node 24:
- opaque v1 inside profile: 1,175,422 bytes including descriptors
- tensor lane profile: 1,120,926 bytes including descriptors
- saving: 54,496 bytes (4.64%) compared with the opaque representation

The tests restore and hash the exact original. This is a synthetic
storage result, not compression of stories260K, HAUHAU or Lean Prover
weights. The real model benchmark remains pending until their bytes are
available in a local execution environment.

BitSOLfs integration uses payload.ocmc as an opaque binary artifact and
pins both descriptor layers; after independent chain readback, decode
through this profile and check the original SHA-256 and torrent identity
via the existing Magnet Service payload admission. No new on-chain
manifest format is introduced, no actual chain publication is implemented.
For unknown geometry, no adaptive transformation is attempted.

Cross-model content deduplication, model-aware lossy quantization,
quality evaluation, formal Lean proof, streaming multi-GB BitSOLfs
distribution and testnet storage are separate future gates.
