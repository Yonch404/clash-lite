import { existsSync } from 'fs'
import { mkdir, rm, writeFile } from 'fs/promises'
import path from 'path'

// Temporary one-time patch for upgrades from builds that bundled sing-box components.
const PATCH_ID = 'remove-legacy-sing-box-artifacts-v1'

function markerPath(rootDir: string): string {
  return path.join(rootDir, '.upgrade-patches', `${PATCH_ID}.done`)
}

function legacyArtifactPaths(rootDir: string): string[] {
  return [
    path.join(rootDir, 'work', 'run'),
    path.join(rootDir, 'work', 'subcores'),
    path.join(rootDir, 'sing-box'),
    path.join(rootDir, 'sing-box-update')
  ]
}

export async function removeLegacySingBoxArtifacts(rootDir: string): Promise<string[]> {
  const completedMarker = markerPath(rootDir)
  if (existsSync(completedMarker)) return []

  const artifacts = legacyArtifactPaths(rootDir)
  const existingArtifacts = artifacts.filter((artifact) => existsSync(artifact))
  const results = await Promise.allSettled(
    existingArtifacts.map((artifact) => rm(artifact, { recursive: true, force: true }))
  )
  const failures = results
    .map((result, index) => ({ result, artifact: existingArtifacts[index] }))
    .filter(
      (item): item is { result: PromiseRejectedResult; artifact: string } =>
        item.result.status === 'rejected'
    )

  if (failures.length > 0) {
    throw new AggregateError(
      failures.map(({ result }) => result.reason),
      `Failed to remove legacy sing-box artifacts: ${failures
        .map(({ artifact }) => artifact)
        .join(', ')}`
    )
  }

  await mkdir(path.dirname(completedMarker), { recursive: true })
  await writeFile(completedMarker, '')
  return existingArtifacts
}
