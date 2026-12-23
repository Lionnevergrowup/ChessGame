// 生成 docs/ 下的网页，每个页面的代码、样式、棋子都合成一个文件。--serve 时改完自动重建。
import { build, context } from 'esbuild';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';

const PAGES = { index: 'main', rules: 'rules' }; // 页面 → 入口脚本

const bundle = {
  entryPoints: Object.fromEntries(
    Object.entries(PAGES).flatMap(([page, script]) => [
      [`${page}.script`, `src/${script}.js`],
      [`${page}.style`, `src/${page === 'index' ? 'style' : page}.css`],
    ]),
  ),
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
      const text = (name) => r.outputFiles.find((f) => f.path.endsWith(`/${name}`)).text.trim();
      for (const page of Object.keys(PAGES)) {
        const parts = {
          '/*{{css}}*/': text(`${page}.style.css`),
          '/*{{js}}*/': text(`${page}.script.js`).replaceAll('</script', '<\\/script'),
          '<!--{{pieces}}-->': (await readFile('src/pieces.svg', 'utf8')).trim(),
        };
        let html = await readFile(`src/${page}.html`, 'utf8');
        for (const [mark, value] of Object.entries(parts)) html = html.replace(mark, () => value);
        await writeFile(`docs/${page}.html`, html);
        console.log(`docs/${page}.html  ${(Buffer.byteLength(html) / 1024).toFixed(0)} KB`);
      }
    }),
  }],
};

if (process.argv.includes('--serve')) {
  await (await context(bundle)).watch();
  createServer(async (req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(await readFile(req.url.startsWith('/rules') ? 'docs/rules.html' : 'docs/index.html'));
  }).listen(8000, () => console.log('http://localhost:8000'));
} else await build(bundle);
