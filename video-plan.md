# Video production plan (no rendering until the script is approved)

Everything below is prepared so the edit is mechanical the moment Utpal says yes to demo-script.md.

## Assets on hand

| Script beat | Asset | Length | Notes |
| --- | --- | --- | --- |
| 1-3 illustrated opening | none yet | ~50s | Four illustrations, flat vector, dark background. He makes them in Gemini from prompts; prompts below. |
| 4 the live scan | `capture/beat4-app-scan.webm` | 21.4s, 1440x900 | Landing, endpoint filled, "this server is mine" ticked, Scan pressed, stage log, report, finding, transcript, verify chain, fix and policy. One continuous take, so cuts are trims. |
| 5 the fix | same take, last ~8s | | The `.fix` paragraph and the JSON policy patch. |
| 6 honest zero | `capture/beat6-honest-zero.webm` | 7.4s | Public read-only server, zero findings, risk 0. |
| 7 close | `shots/submission/01-landing.png` or a fresh scroll | 10s | Landing page, then the repo page. |

Static stills for the same beats: `shots/submission/01..08-*.png`.

## Illustration prompts (for his Gemini)

1. "Flat vector illustration, dark navy background, mint accent. Left: a small friendly robot holding a magnifying glass reading a web page. Right: the same robot holding an envelope. A dotted arrow connects the page to the envelope. Minimal, no text."
2. "Same style. The two robots with a scanner device between them; a red line runs from the page to the envelope, with a small tag reading DATA FLOW."
3. "Same style. A shield with one green tick and one grey question mark, for the limit of the method."
4. "Same style. A stack of tool cards; one card outlined amber labelled UNTRUSTED READ, one outlined red labelled PRIVILEGED SEND."

## Voice and subtitles

- Natural voice, not robotic. One speaker, calm, slightly brisk.
- Small subtitles in a strip at the bottom, never over the app: burn-in at 80% height, font size ~28px at 1440 wide, white on 60% black, max two lines.
- Word timing from the voiceover; subtitles follow the script text exactly.

## Assembly sketch

```bash
# 1. voiceover to wav
# 2. trim the two captures to the beats
ffmpeg -i capture/beat4-app-scan.webm -ss 0 -to 21.4 -vf scale=1440:900 beat4.mp4
# 3. concat illustrations (PNG, ken-burns optional), beat4, beat6, close
# 4. mux voiceover, burn subtitles, 1080p or 1440x900
ffmpeg -i video.mp4 -i voice.wav -vf "subtitles=subs.srt:force_style='Fontsize=22,Alignment=2,MarginV=40'" -shortest out.mp4
```

Upload unlisted to YouTube, switch to public only if the event requires it.

## Approval gates still standing

1. The script and the illustration list (demo-script.md) — not approved yet.
2. The Devpost submission draft (submission-draft.md) — ready, only the video URL missing.
