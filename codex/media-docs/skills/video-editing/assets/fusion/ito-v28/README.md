# ITO V28 Fusion compatibility examples

These are preserved technical compatibility examples, **not recommended production defaults**. Native import and render checks establish that the graphs execute; visual review found blown highlights in Bloom, a strong green channel remap in RGB, and a translated full-frame border in Halo. Tune and visually review any derived look before production use.

This versioned bundle preserves the original ITO_V22 installation. It contains three serialized Fusion tool graphs. The macOS-only Lua installer that originally shipped with them has been removed from this repo (its hash stays in provenance.json). A sanitized summary and hashes of the separately retained native evidence are recorded in [provenance.json](provenance.json); installation alone is not import/render proof.

## Install

Copy the three .setting files into an `ITO_V28` subfolder of your user Fusion Macros folder (create the subfolder if needed). DaVinci Resolve's manual lists these user Macros folders:

| OS | User Macros folder |
|---|---|
| Windows | `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Macros` |
| Linux | `~/.local/share/DaVinciResolve/Fusion/Macros` |
| macOS | `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Macros` |

Fusion resolves the same folder through its `Macros:` path map (Fusion page → Fusion → Fusion Settings → Path Map), so check there if your installation uses a different location. Restart Resolve (or reopen the Fusion page) so the macros appear under Effects → Tools → Macros. Before copying, compare each file's SHA-256 with [provenance.json](provenance.json), and do not overwrite a different existing file of the same name. No installer script ships with this bundle. Keep ITO_V22 in its own folder; do not replace it. The prior native verification run (initial and idempotent second execution with the bundled Lua runtime) used the removed installer; see [provenance.json](provenance.json).

## Import and wire

The verified host API route is TimelineItem.ImportFusionComp with the actual .setting path. These files are tool-graph snippets, not complete footage compositions or one-click tracked effects. Connect the clip's MediaIn output to the first image tool, then the last image tool to MediaOut. Preserve the serialized internal links.

| Setting | External image chain |
|---|---|
| FlashEtherealBloom | MediaIn → ITO_V28_FlashGain → FlashBloom → FlashColor → MediaOut |
| RGBDisplacement | MediaIn → ITO_V28_RGBBase → RGBShift → RGBSmear → MediaOut |
| SubjectHalo | MediaIn → ITO_V28_SubjectGlow → SubjectFrame → MediaOut; SubjectRect connects to SubjectGlow's EffectMask |

Names after the first node in the table also carry the ITO_V28_ prefix. Use a new composition or duplicate clip when trying these effects, so the existing composition stays available.

## Scope and correction

The original RGB file used the unavailable ChannelBooleans registry identifier and an invalid image input name. V28 uses the live registered ChannelBoolean with Background and Foreground connected to RGBBase. It preserves the original selectors 4/3/2. The resulting effect is channel remapping, slight scale and directional smear; its historical filename does not establish separate-channel spatial displacement.

SubjectHalo is a static rectangular effect mask plus a position adjustment. It performs no subject detection or tracking. Bloom and Halo otherwise retain their original numeric parameters. One exception in effect: both SoftGlow nodes store their size as `GlowSize`, but Fusion saves the SoftGlow size control as `XGlowSize` (with `LockXY`/`YGlowSize`), so the preserved 18/12 sizes are most likely ignored on import and SoftGlow's default size applies. Set the glow size by hand when tuning these examples. Original settings and failure evidence remain preserved.

These native tests are separate from the finished V28 film, whose source-derived treatments use rendered media. They do not modify that film or its portable archive.
