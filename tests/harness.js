import vm from 'node:vm';
import fs from 'node:fs/promises';
import path from 'node:path';
export async function loadModule(entry, real, stubs, globals = {}) {
    const context = vm.createContext({ console, structuredClone, TextEncoder, btoa, setTimeout, clearTimeout, AbortController, ...globals });
    const modules = new Map();
    const root = path.resolve('.');
    const moduleFor = async file => {
        if (modules.has(file)) return modules.get(file);
        const relative = path.relative(root, file);
        const source = await fs.readFile(file, 'utf8');
        const mod = new vm.SourceTextModule(source, { context, identifier: file });
        modules.set(file, mod);
        return mod;
    };
    // Pre-create synthetic modules with all exports requested from each stub.
    const stubExports = new Map();
    for (const file of real) {
        const source = await fs.readFile(path.join(root, file), 'utf8');
        for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
            const resolved = path.resolve(root, path.dirname(file), match[2]);
            if (real.includes(path.relative(root, resolved))) continue;
            const names = stubExports.get(resolved) || new Set();
            match[1].split(',').map(x => x.trim().split(/\s+as\s+/)[0]).filter(Boolean).forEach(x => names.add(x));
            stubExports.set(resolved, names);
        }
    }
    for (const [file, names] of stubExports) {
        const rel = path.relative(root, file);
        const values = stubs[rel] || stubs[path.basename(file)] || {};
        modules.set(file, new vm.SyntheticModule([...names], function() {
            for (const name of names) this.setExport(name, values[name] ?? (() => {}));
        }, { context, identifier: file }));
    }
    const main = await moduleFor(path.resolve(root, entry));
    await main.link((specifier, from) => moduleFor(path.resolve(path.dirname(from.identifier), specifier)));
    await main.evaluate();
    return { module: main.namespace, modules, context };
}
