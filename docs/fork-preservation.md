# Fork features that an upstream sync must preserve

`config/fork-features.yml` is the complete fork feature inventory. This page records
the acceptance rules for the self-hosted relay and speech features that must be
checked during every upstream integration. A successful Git merge alone does not
prove that these features still work.

## Self-hosted mobile relay

- Packaged relay sign-in uses `https://orca-auth.karldigi.dev`; the relay director
  uses `https://orca-relay.karldigi.dev`. Preserve the packaged overlay and explicit
  environment override precedence. Do not replace these with upstream's hosted
  defaults during conflict resolution.
- Preserve the separate own-auth issuer and self-hosted combined relay, durable
  SQLite state, ES256 signing key/JWKS, account administration, and deployment
  image inputs. Never regenerate production signing keys or reset a live volume
  as part of a source sync.
- Preserve encrypted desktop session persistence and the packaged fail-closed
  behavior when secure storage is unavailable.
- Preserve trusted-machine expiry behavior, logout, password/auth-epoch changes,
  device revocation, invite expiry, and grace-credential limits. The combined
  relay's `ORCA_RELAY_KEY_EXPIRY_DISABLED` option remains opt-in; it must not bypass
  JWT expiry, invite expiry, revocation, or retired credential versions.
- Preserve self-hosted push configuration and the fork's image workflows.
- Check upgrades against a restored SQLite database, including assignment inventory
  queries. Fresh database creation and HTTP health probes do not prove that existing
  relay state has migrated; keep the SQLite schema migration regression test.
- Recheck desktop restart, silent refresh, expired outer-credential recovery,
  phone reconnect, device revoke, and LAN-only pairing independently.
- Mobile relay hosting does not establish self-hosted Bots connector support.
  Keep Bots connector sign-in and service requirements explicit.

See [machine trust](reference/own-mobile-relay-key-expiry.md) and `CONTEXT.md`.

## Mobile pet voice

- Keep `mobile/packages/expo-pet-speech`, Expo autolinking/build configuration,
  and the mobile pet-speech subscription/root bridge connected to their owners.
- Keep exact-event admission distinct from final playback completion. An admitted
  event is not proof that it was spoken.
- Preserve FIFO delivery, process-wide duplicate ownership, and the losing
  phone/host's silent rejection. A duplicate must not settle another host's event.
- Preserve the shared 2000-code-point safety limit and native boundary checks.
- Preserve Cantonese voice selection, device-local rate preferences, Test Voice
  readback, sentence captions, and karaoke timing.
- Preserve foreground-service/background playback, reconnect hold, Keep host
  preferences, and the notification pause latch. Incoming speech stays silent
  after Pause until the user resumes it.
- Preserve truthful cancellation, transport teardown, and timeout outcomes.
  Never convert a timeout or missing completion into `spoken`.
- Validate Android native decisions and JS/RPC behavior. Device-side completion
  and a human hearing the utterance are separate pieces of evidence.

## Mac speech and other fork behavior

- Preserve the `native/speech-macos` helper, packaging, system speech backend,
  live dictation insertion, and mobile remote speech controls.
- Follow every non-superseded inventory feature through upstream file moves:
  automation effort/final reports, Grok bound controls, remote owner identity and
  tab provenance, remote file reads, Herdr, worktree GC, and home AppImage updates.
- Keep folder workspaces and paired/SSH execution hosts in the validation matrix.
- Preserve fork-owned release/update/support/skill/npm entry points and required
  PR checks. Keep desktop and Android releases separate; never rewrite tags.
- Preserve the installed Android application ID and signing identity, and never
  reduce `versionCode`. Upstream's new Android application ID is not an ordinary
  in-place upgrade of the fork APK.

## Mobile validation data delta

The attended 2026-12 sync repairs three stale content addresses in
`mobile/rpc-foundation/goldens/browser-pointer-click-fallback.json`, inherited
unchanged from upstream `9bbe0828`: `002a5bcbde42` → `698022290be3`,
`9855d4ec3415` → `53191d844baf`, and `d333a2a9fd72` → `29d72ecf7376`.
Only pool keys and checkpoint references change; recorded values stay intact.
The RPC diff reader repairs the exact historical file identified by its full
canonical SHA-256 so comparisons against the immutable base remain possible.
Working-tree goldens and every other historical payload keep strict validation.

## Integration gate

1. Record the exact fork baseline and upstream target before merging.
2. Inspect conflicts and automatically merged call sites for these invariants.
3. Update inventory paths when upstream moves the owning code. Keep one active
   implementation per behavior rather than restoring obsolete parallel modules.
4. Run focused relay, pet-speech, speech/native, and affected feature tests, then
   `ORCA_BACKGROUND_LAUNCH=1 pnpm check:changed --maxWorkers=2`.
5. Validate new/migrated profiles in isolation before opening production data.
   Do not let copied automations or bots issue duplicate external actions.
6. Pass the full exact-head PR workflow before landing. Source integration does
   not deploy a relay, replace an installed app, or publish a release.
