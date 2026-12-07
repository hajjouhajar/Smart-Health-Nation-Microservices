// Compile the existing Scribe component for the HDE service's Maven resources.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const dependencies = path.join(root, 'target/local-preview/node_modules');
const output = path.resolve(root, '../ms-health-data-exchange/p1-portal/target/generated-resources/static/medical-scribe');
fs.mkdirSync(output, {recursive: true});
require(path.join(dependencies, 'esbuild')).buildSync({
  entryPoints: [path.join(__dirname, 'PortalMedicalScribe.jsx')],
  bundle: true, minify: true, nodePaths: [dependencies], outdir: output, loader: {'.png': 'dataurl'},
  define: {'process.env.NODE_ENV': '"production"'}
});
fs.writeFileSync(path.join(output, 'frame.html'), '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Medical Scribe</title><link rel="stylesheet" href="/medical-scribe/PortalMedicalScribe.css"></head><body style="margin:0"><div id="root"></div><script src="/medical-scribe/PortalMedicalScribe.js"></script></body></html>');
console.log('Medical Scribe compile dans les ressources Maven Health Data Exchange.');
