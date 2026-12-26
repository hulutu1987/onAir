# onAir editor

Choose a topic and a format, fill in the headline and story, then tap **Preview**. You can draft before verification. Before publishing, verify your real name, photo and contact details, check the facts, and confirm you have permission to use the text and photos.

| Format | Story limit | Layout |
| --- | ---: | --- |
| Brief | 300 characters | Headline, short red divider, story and photos |
| Report | 1,000 characters | Cover photo, headline, story and remaining photos |
| Feature | 2,000 characters | Headline over the cover when present, serif text and wider line spacing |

The headline limit is 120 characters. Limits count Unicode grapheme clusters after formatting, including remaining spaces and line breaks. Switching formats preserves the entire draft. If the text exceeds a limit, you can edit it before publishing.

- **Format** previews six on-device tools. Clean up spacing and punctuation, split long paragraphs at sentence boundaries, turn lines into bullets, numbers or quotes, or remove list and quote markers. Tap **Apply** to accept a preview. If a change exceeds the template limit, your draft stays intact. Tap **Undo last tool edit** before typing again to revert a change.
- **Gemma** appears when your service enables cloud editing and your account is online. Review the text and remove sensitive information before tapping **Send to Gemma**. That request shares the headline, story and template with Google Gemma 4 running on Cloudflare. Photos, video and profile details are excluded. Check facts, names, numbers and quotations against your original, then tap **Apply changes** or **Discard**. This is separate from regular account draft sync.
- The editor saves one working draft on this device. On a configured community service the draft, edited JPEGs, captions and formatting choices sync across phones using the same account. Publishing clears the active draft. Open **Write → … → Draft history** to recover earlier versions after overlapping edits. Before switching phones, check that **Profile → Library sync** shows **Synced**.
- **Add photo** accepts up to four images. Each exports as a JPEG of up to 2 MB without original GPS metadata. Rotate, crop, zoom or drag the image. Adjust brightness, contrast and saturation, set the cover and add a caption and credit of up to 150 characters.
- **AI proofread** checks spelling with on-device Foundation Models where available. English drafts can also use the system English spell checker. A local English and Chinese dictionary checks common mistakes even when the AI model is unavailable. Review and select each correction before applying it. The tool cannot verify facts.
- **Translate** uses Apple Translation. It defaults to English for source text in other languages. For English drafts it suggests another supported language from the device preferences or Simplified Chinese. You can choose from 11 target languages, compare versions, copy the translation or use it in your draft. Some languages require a download. Neither language tool requires a third-party key.

## Local checks

On Apple Silicon with Xcode installed, run this command from the iOS directory.

```sh
./EditorChecks/check.sh
```

The script uses /Applications/Xcode.app by default. Set DEVELOPER_DIR to use a different installation. It type-checks the editor in Swift 5 mode with an iOS 18 device target and runs macOS logic tests in a temporary directory. The tests use synthetic text and images. They cover English and Chinese formatting, Unicode limits, control characters, caption length, selective corrections, protected social handles and links, draft storage, photo cleanup, rotation, cropping, JPEG export and GPS removal.

Verify model suggestions, the system spelling dictionary and translation packs on a supported device.
