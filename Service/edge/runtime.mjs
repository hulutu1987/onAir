// esbuild injects these imports only at the corresponding use sites.
// Keep the Worker's global URL constructor untouched.
export {Buffer} from 'node:buffer'
function parseURL(value,base) {
  try {return new URL(value,base)} catch {return null}
}
export {parseURL as 'URL.parse'}
