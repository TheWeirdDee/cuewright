# Transcription accuracy on LibriSpeech

Word error rate (WER) of the transcription Cuewright's workers run, measured on public reference transcripts.

| Subset | Utterances (one per speaker) | Reference words | WER, normalized | WER, strict | Substitutions / deletions / insertions (normalized) |
|---|---:|---:|---:|---:|---|
| test-clean | 40 | 943 | **4.7%** | 5.3% | 38 / 2 / 4 |
| test-other | 33 | 581 | **10.2%** | 10.3% | 46 / 3 / 10 |

29 of 73 utterances were transcribed with no word errors. 582 s of audio took 255 s of inference on a Windows laptop CPU (Intel, 2 threads, int8), about 2.3× real time.

## What was measured

- **Model and decoding:** exactly what the workers run, through the same function (`workers/cuewright_workers/asr.py`): `Systran/faster-whisper-base` at revision `ebe41f70d5b6`, compute type int8, beam 5, word timestamps, no VAD, no previous-text conditioning, language en.
- **Data:** [LibriSpeech](https://www.openslr.org/12) test-clean and test-other (CC BY 4.0; Panayotov, Chen, Povey and Khudanpur, ICASSP 2015). The first utterance by ID from every speaker: 40 speakers in test-clean, 33 in test-other. test-other is the harder half, with stronger accents and noisier recordings.
- **Archives used:** `test-clean.tar.gz` sha256 `39fde525e59672dc6d1551919b1478f724438a95aa55f874b576be21967e6c23`, `test-other.tar.gz` sha256 `d09c181bba5cf717b3dee7d4d592af11a3ee3a09e08ae025c5506f6ebe961c29`, downloaded from openslr.org on 9 Dec 2026.
- **Scoring:** word-level Levenshtein edits ÷ reference words, summed over utterances. *Strict:* lowercase, hyphens to spaces, punctuation removed. *Normalized:* strict, plus "Mr./Mrs./Dr." and integers spelled out, because LibriSpeech references spell them out. The normalized score is the one to quote; strict shows how much is formatting.
- **Per-utterance results:** [`librispeech-wer.json`](librispeech-wer.json) has every reference, hypothesis and edit count.

## Hardest utterances

| Utterance | Subset | WER | Reference (excerpt) | Cuewright output (excerpt) |
|---|---|---:|---|---|
| `533-1066-0000` | test-other | 100% | when churchyards yawn… | when Church Arts Yarn.… |
| `6432-63722-0000` | test-other | 64% | but scuse me didn't yo figger on doin some detectin an give up fishin… | But excuse me, Daniel, for going on during some detectives and giving … |
| `8188-269288-0000` | test-other | 56% | annie colchester had begun to make friends with leslie… | Any coachister had begun to make brains with Liz Lee.… |
| `2414-128291-0000` | test-other | 40% | what hath happened unto me… | What has happened to me?… |
| `4446-2271-0000` | test-clean | 38% | mainhall liked alexander because he was an engineer… | Main hall light Alexander because he was an engineer.… |
| `8461-258277-0000` | test-other | 33% | when it was the seven hundred and eighteenth night… | When it was the 700th and 18th night,… |

## What this does not show

- **Timing accuracy.** LibriSpeech has no reference word timings, so cue start and end times aren't scored here.
- **Other kinds of speech.** This is read audiobook speech in English. Conversations, overlapping speakers, music and other languages will score differently.
- **The verifier's decisions.** This measures the workers' transcription only. The verifier (a separate model operated by Cuewright) decides whether a section is paid; it is not a reference transcript.
- **A sample, not the full test sets.** 73 utterances, one per speaker. Covering every speaker comes at the cost of fewer words per speaker.

## Reproduce

```bash
curl -LO https://www.openslr.org/resources/12/test-clean.tar.gz && tar -xzf test-clean.tar.gz
curl -LO https://www.openslr.org/resources/12/test-other.tar.gz && tar -xzf test-other.tar.gz
pip install -r workers/requirements.txt
python scripts/quality/librispeech_wer.py ./LibriSpeech ./out
```
