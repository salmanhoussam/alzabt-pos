# Synthetic SG1 prototype: eligibility and completion boundary

This is a proposed, unreviewed boundary for the synthetic prototype only. It does
not change the production installer hold or prove that an Alzabt POS release is
safe. All installation and removal trials require a separately authorized,
disposable Windows host and synthetic files. The existing ISO-1 verifier accepts
only its pinned workflow, event and signed hosted-runner context; this change
neither modifies that policy nor authorizes a new workflow.

## Scope implemented in source

The candidate supports a non-elevated, authenticated interactive principal on
64-bit Windows with an NTFS fixed local drive, a profile owned by its SID, and
unredirected profile/AppData paths. It resolves the destination from the actual
current principal's LocalAppData known folder; the fixed destination is
`Alzabt-SG1-Architecture-Prototype`. Unsupported command-line overrides, other
target directories, reparse points, final-path aliases, inaccessible checked
objects and an existing target are refused. Directory handles are retained while
accessing the target; file deletions use verified handles. These controls are
source claims until validated under the specified Windows configurations.

Before creation, the candidate inspects named current-account legacy/SG1 and
prototype-data paths; named paths under Program Files (both architectures) and
ProgramData; immediate Alzabt-named entries in current and common shortcut
folders; and both registry views of HKCU/HKLM uninstall, Run and RunOnce keys.
An error during these observations fails admission. A conflicting profile or
registered name is refused. The code does not run a previous uninstaller,
write a registry registration, or create shortcuts.

This is not proof that the machine is legacy-free. Other accounts' profiles,
unloaded hives and arbitrary files are not enumerated or treated as clean;
unrelated accounts do not themselves cause refusal. The chosen path controls
intend to avoid their state, but owner identity, ACLs, object aliasing, machine
registrations under unenumerated names, nested or misleading shortcuts, and
concurrent changes are not yet demonstrated across users. D2 remains open until
these gaps are addressed or the bounded scope is independently proven. The
approved D2 direction does not establish that a clean installation is
impossible; it requires evidence that this implementation does not yet have.

## Completion contract

The installed uninstaller waits for a worker and returns its error or timeout.
Zero additionally requires target removal, matching synthetic-data and backup
snapshots, and removal of the owned temporary worker and directory. A worker
file and directory are deleted by verified handle identity after the process
exits. When Windows prevents removal of the running installed uninstaller, the
operation returns nonzero rather than reporting success. An externally located,
identical `Uninstall.exe --complete-uninstall` can perform synchronous removal
without its installed image remaining in use; it validates the target, contents,
path handles and synthetic-data snapshots. This alternate completion path is not
yet tested as an installed application. `--delete-app-data` is always refused.

Synthetic data snapshot limits are 256 entries and 32 MiB per file. Snapshot
comparison is an additional check, not a proof against concurrent writes or
power loss. If any check fails after a deletion, the operation returns nonzero;
it does not promise transactional rollback or automatic repair.

## Required disposable-host run

After separate security review of the existing signed host policy and the
specific added steps, build from the exact commit and execute the guarded
`hosted-validation.ps1` on the admitted disposable Windows runner. It records
synthetic before/after files, scoped registry and shortcuts, and exit codes for
custom destination refusal, a conflicting synthetic profile, clean installation,
duplicate refusal, explicit data-deletion refusal, an unexpected-file cleanup
failure and external synchronous completion with retained synthetic ledger and
backup. Also test the installed-image launcher, substituted/linked paths,
access failures, other principals, worker timeout, concurrent edits and process
interruption. Those additional cases are not automated in the draft harness.
Do not push or execute the hosted validation without the separate authorization.
