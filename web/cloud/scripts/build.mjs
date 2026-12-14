/**
 * build.mjs — worker 生产构建（wrangler deploy 的 [build] command）。
 *
 * 为什么不用 wrangler 内置打包：workerd 禁止 WebAssembly.instantiate(字节)
 * 与 eval/new Function，多格式解压库（node-unrar-js / 7z-wasm / xz-decompress）
 * 需要三个 onLoad 源码补丁 + wasm 走 CompiledWasm 模块规则（external + 复制
 * 到产物目录），wrangler 内置管线做不到，必须自定义 esbuild。
 *
 * 产物：dist/worker.mjs + dist/wasm/*.wasm（wrangler.toml 的 [[rules]]
 * CompiledWasm glob 会收 dist/wasm 下的 wasm 文件）。
 */
import * as esbuild from 'esbuild';
import { readFileSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { limitWasmMemory } from './wasmMemory.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertProductionFrontend, assertProductionWorker } from '../../scripts/productionArtifacts.mjs';

const CLOUD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** stub：emscripten node 分支的 fs 引用（实际不会走到——wasm 走预编译模块）。 */
export const STUB_DIR = path.join(CLOUD_DIR, 'scripts/stubs');

/**
 * embind 补丁：emscripten 的 createNamedFunction 与 craftInvokerFunction 都靠
 * new Function 代码生成（workerd 禁止）。前者直通（仅丢函数名）；后者替换为
 * 语义逐行对齐的通用闭包调用器。
 */
export const GENERIC_CRAFT_INVOKER = `function craftInvokerFunction(humanName, argTypes, classType, cppInvokerFunc, cppTargetFunc) {
  var argCount = argTypes.length;
  if (argCount < 2) throwBindingError("argTypes array size mismatch! Must at least get return value and 'this' types!");
  var isClassMethodFunc = argTypes[1] !== null && classType !== null;
  var needsDestructorStack = false;
  for (var i = 1; i < argTypes.length; ++i) {
    if (argTypes[i] !== null && argTypes[i].destructorFunction === undefined) { needsDestructorStack = true; break; }
  }
  var returns = argTypes[0].name !== "void";
  var retType = argTypes[0];
  var classParam = argTypes[1];
  var expectedArgs = argCount - 2;
  return function () {
    if (arguments.length !== expectedArgs) throwBindingError("function " + humanName + " called with " + arguments.length + " arguments, expected " + expectedArgs + " args!");
    var destructors = needsDestructorStack ? [] : null;
    var wired = [];
    if (isClassMethodFunc) wired.push(classParam.toWireType(destructors, this));
    for (var i = 0; i < expectedArgs; ++i) wired.push(argTypes[i + 2].toWireType(destructors, arguments[i]));
    var rv = cppInvokerFunc.apply(null, [cppTargetFunc].concat(wired));
    if (needsDestructorStack) {
      runDestructors(destructors);
    } else {
      for (var i = isClassMethodFunc ? 1 : 2; i < argTypes.length; ++i) {
        var w = i === 1 ? wired[0] : wired[(i - 2) + (isClassMethodFunc ? 1 : 0)];
        if (argTypes[i] && argTypes[i].destructorFunction) argTypes[i].destructorFunction(w);
      }
    }
    if (returns) return retType.fromWireType(rv);
  };
}`;

export const patchEmbind = {
  name: 'patch-embind',
  setup(b) {
    b.onLoad({ filter: /node-unrar-js[/\\]dist[/\\]js[/\\]unrar\.js$/ }, (a) => {
      let c = readFileSync(a.path, 'utf8');
      const needle =
        'return new Function("body","return function "+name+"() {\\n"+\'    "use strict";\'+"    return body.apply(this, arguments);\\n"+"};\\n")(body)';
      if (!c.includes(needle)) throw new Error('unrar.js createNamedFunction needle 未命中（库升级了？）');
      c = c.replace(needle, 'return body');
      const start = c.indexOf('function craftInvokerFunction(');
      const tailMarker = 'return invokerFunction}';
      const end = c.indexOf(tailMarker, start);
      if (start < 0 || end < 0) throw new Error('unrar.js craftInvokerFunction 边界未命中（库升级了？）');
      c = c.slice(0, start) + GENERIC_CRAFT_INVOKER + c.slice(end + tailMarker.length);
      return { contents: c, loader: 'js' };
    });
  },
};

/** xz 补丁：xz-decompress 内部 instantiate(字节) → 读全局预编译模块。 */
export const patchXz = {
  name: 'patch-xz',
  setup(b) {
    b.onLoad({ filter: /xz-decompress[/\\].*\.js$/ }, (a) => {
      let c = readFileSync(a.path, 'utf8');
      if (!c.includes('WebAssembly.instantiate(')) {
        throw new Error('xz-decompress instantiate needle 未命中（库升级了？）');
      }
      c = c.replace(
        /WebAssembly\.instantiate\(([^,]+),\s*wasmOptions\)/,
        'Promise.resolve({ instance: new WebAssembly.Instance(globalThis.__OSL_XZ_MODULE__, wasmOptions) })',
      );
      return { contents: c, loader: 'js' };
    });
  },
};

/** 7z 补丁：process.binding("constants")["fs"] 在 workerd 未实现（nodefs 专用）。 */
export const patch7z = {
  name: 'patch-7z',
  setup(b) {
    b.onLoad({ filter: /7z-wasm[/\\]7zz\.umd\.js$/ }, (a) => {
      let c = readFileSync(a.path, 'utf8');
      const needle = 'process.binding("constants")["fs"]';
      if (!c.includes(needle)) throw new Error('7zz.umd.js process.binding needle 未命中（库升级了？）');
      c = c.split(needle).join('({})');
      return { contents: c, loader: 'js' };
    });
  },
};

/** smoke 与生产共用的 esbuild 配置。 */
export const sharedBuildOpts = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  external: ['module', '*.wasm'],
  alias: {
    '@shared': path.resolve(CLOUD_DIR, '../../packages/shared/src'),
    path: path.join(STUB_DIR, 'path.mjs'),
    fs: path.join(STUB_DIR, 'fs.mjs'),
    crypto: path.join(STUB_DIR, 'crypto.mjs'),
  },
  define: { __dirname: '"/bundle"', __OSL_DEV_AUTH__: 'false' },
  minifySyntax: true,
  plugins: [patchEmbind, patchXz, patch7z],
  logLevel: 'warning',
};

/** 开发登录必须由独立本地配置显式选择，绝不读取环境变量。 */
export const localBuildOpts = {
  ...sharedBuildOpts,
  define: { ...sharedBuildOpts.define, __OSL_DEV_AUTH__: 'true' },
};

/** 只给生成的副本收紧 memory 最大值至32MiB，源WASM不变；smoke和部署共用。 */
export function copyWasmTo(outDir) {
  const src = path.join(CLOUD_DIR, 'wasm');
  const dst = path.join(outDir, 'wasm');
  mkdirSync(dst, { recursive: true });
  for (const f of readdirSync(src)) if (f.endsWith('.wasm')) {
    writeFileSync(path.join(dst, f), limitWasmMemory(readFileSync(path.join(src, f)), 512));
  }
}

// 直接执行时：打生产 bundle（被 wrangler [build] command 调用）
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const localDevAuth = process.argv.slice(2).includes('--local-dev-auth');
  if (!localDevAuth) assertProductionFrontend(path.resolve(CLOUD_DIR, '../dist'));
  // 产物目录：旧 cloud/dist 曾被系统句柄锁定（EPERM，cmd rmdir 都拒绝），
  // 改用 dist-out；rmSync 容错——esbuild 覆盖写 outfile，清理失败不致命。
  const outDir = path.join(CLOUD_DIR, localDevAuth ? 'dist-dev' : 'dist-out');
  try {
    rmSync(outDir, { recursive: true, force: true });
  } catch {
    /* 目录被锁时跳过清理，esbuild 直接覆盖 */
  }
  mkdirSync(outDir, { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(CLOUD_DIR, 'src/worker.ts')],
    outfile: path.join(outDir, 'worker.mjs'),
    ...(localDevAuth ? localBuildOpts : sharedBuildOpts),
  });
  if (!localDevAuth) assertProductionWorker(path.join(outDir, 'worker.mjs'));
  copyWasmTo(outDir);
  console.log(`[build] ${path.basename(outDir)}/worker.mjs + wasm/*.wasm 完成`);
}
