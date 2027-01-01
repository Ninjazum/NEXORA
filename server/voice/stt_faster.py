# NEXORA — local speech-to-text with faster-whisper (run by NEXORA with `python -I`, never by itself).
# Offline only: the model is loaded from a LOCAL folder (NEXORA_FW_MODEL_DIR); downloads are forbidden
# (HF_HUB_OFFLINE=1 is set by NEXORA). Prints one JSON line: {"text": ..., "language": ..., "seconds": ...}.
import json
import sys


def main():
    if len(sys.argv) < 4:
        print(json.dumps({"error": "usage: stt_faster.py <model_dir> <audio.wav> <lang|auto>"}))
        return 2
    model_dir, wav, lang = sys.argv[1], sys.argv[2], sys.argv[3]
    from faster_whisper import WhisperModel  # imported here so a missing package gives a clear error

    model = WhisperModel(model_dir, device="auto", compute_type="int8", local_files_only=True)
    segments, info = model.transcribe(wav, language=None if lang == "auto" else lang, vad_filter=True, beam_size=1)
    text = " ".join(s.text.strip() for s in segments).strip()
    print(json.dumps({"text": text, "language": info.language, "seconds": round(info.duration, 2)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
