"""Segmentation must cover every sample exactly once: a gap would be unpaid missing speech, an overlap paid twice."""
import random

import pytest

pytest.importorskip("av")
from cuewright_workers import media as m

SR = m.SAMPLE_RATE


@pytest.mark.parametrize("seconds", [1, 7.9, 20, 29.9, 30.1, 41, 61.3, 600, 3599.7])
@pytest.mark.parametrize("seed", range(5))
def test_cuts_cover_the_recording_exactly_once(seconds, seed):
    rng = random.Random(seed)
    n = int(seconds * SR)
    speech, at = [], 0
    while at < n:
        end = min(n, at + int(rng.uniform(0.5, 12) * SR))
        speech.append((at, end))
        at = end + int(rng.uniform(0.05, 2) * SR)
    cuts = m.plan_cuts(n, speech)
    assert cuts[0][0] == 0 and cuts[-1][1] == n
    assert all(a[1] == b[0] for a, b in zip(cuts, cuts[1:]))
    assert all(0 < e - s <= m.MAX_S * SR for s, e in cuts)


def test_too_many_segments_is_refused():
    with pytest.raises(m.MediaError) as e:
        m.plan_cuts(int(m.MAX_SEGMENTS * m.MAX_S * 2 * SR), [])
    assert e.value.code == "TOO_MANY_SEGMENTS"


def test_silence_is_refused_before_anyone_is_asked_to_pay(tmp_path, monkeypatch):
    import numpy as np

    monkeypatch.setattr(m, "speech_intervals", lambda pcm: [])
    src = tmp_path / "silent.wav"
    m.write_wav(src, np.zeros(SR * 3, dtype=np.int16))
    with pytest.raises(m.MediaError) as e:
        m.process(src, tmp_path / "out")
    assert e.value.code == "NO_SPEECH"
