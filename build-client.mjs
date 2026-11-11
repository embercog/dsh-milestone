// esbuild bundler for the client half. The entry registers through
// window.__ModuleLoader__.load and takes react via the factory's `require`
// parameter, so no module in client/ imports react and esbuild has nothing
// external to resolve: the emitted iife keeps the free `require('react')`
// call inside the factory body, resolved by the host at load time.
import { build } from 'esbuild'

await build({
  entryPoints: ['client/index.ts'],
  bundle: true,
  format: 'iife',
  outfile: 'dist/client.js',
  minify: true,
  keepNames: true,
  target: ['es2022'],
  logLevel: 'info',
})
