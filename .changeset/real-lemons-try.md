---
'@mastra/core': minor
---

Added `readOnlyPaths` to `LocalFilesystem` for write-down/read-up confinement.

An agent session can now be given repo-wide read access while staying confined to writes inside its own directory. Pass `readOnlyPaths` alongside `basePath` and `allowedPaths`: those paths become readable but stay outside the writable set, and any write attempt outside `basePath`/`allowedPaths` throws a `PermissionError`, even if it targets a symlink.

```typescript
// Before: a mount on a product bundle could only read its own directory,
// or had to widen the mount (and its write access) to see the rest of the repo.
const filesystem = new LocalFilesystem({ basePath: './products/checkout' });

// After: read the whole repo, write only inside the mount.
const filesystem = new LocalFilesystem({
  basePath: './products/checkout',
  readOnlyPaths: ['../..'],
});

await filesystem.readFile('../billing/README.md'); // succeeds
await filesystem.writeFile('../billing/notes.md', 'x'); // throws PermissionError
```

Update read-only paths on an existing filesystem instance with the new `setReadOnlyPaths()` method, which mirrors `setAllowedPaths()`. This has no effect on filesystems that never set `readOnlyPaths` — write confinement stays exactly what it was.
