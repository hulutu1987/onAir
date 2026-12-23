// Public identifier only. The random edition path and the publisher identity
// belong in server-side storage and must never be compiled into these modules.
export const projectID = 'onair-project-id'
export const databaseURL = 'https://' + projectID + '-default-rtdb.firebaseio.com'

export function firebaseTarget(endpoint) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectID) ||
      typeof endpoint !== 'string' || !endpoint.startsWith(databaseURL)) return null
  const path = endpoint.slice(databaseURL.length)
  if (!/^\/v1\/[a-f0-9]{48}$/.test(path)) return null
  return {project: projectID, path}
}
