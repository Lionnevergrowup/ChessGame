// 把全部代码、样式、棋子合成一个文件 docs/index.html。--serve 时改完自动重建。
import { build, context } from 'esbuild';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';

const OUT = 'docs/index.html';

const bundle = {
  entryPoints: ['src/main.js', 'src/style.css'],
  bundle: true,
  minify: true,
  write: false,
  outdir: 'out',
  target: ['chrome94', 'safari15.4', 'firefox100'],
  charset: 'utf8',
  legalComments: 'inline',
  plugins: [{
    name: 'inline',
    setup: (b) => b.onEnd(async (r) => {
      if (r.errors.length) return;
      const text = (ext) => r.outputFiles.find((f) => f.path.endsWith(ext)).text.trim();
      const parts = {
        '/*{{css}}*/': text('.css'),
        '/*{{js}}*/': text('.js').replaceAll('</script', '<\\/script'),
        '<!--{{pieces}}-->': (await readFile('src/pieces.svg', 'utf8')).trim(),
      };
      let html = await readFile('src/index.html', 'utf8');
      for (const [mark, value] of Object.entries(parts)) html = html.replace(mark, () => value);
      await writeFile(OUT, html);
      console.log(`${OUT}  ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB`);
    }),
  }],
};

if (process.argv.includes('--serve')) {
  await (await context(bundle)).watch();
  createServer(async (_, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(await readFile(OUT));
  }).listen(8000, () => console.log('http://localhost:8000'));
} else await build(bundle);
