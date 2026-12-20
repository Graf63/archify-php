# archify-php

PHP dependency facts and folder diagrams for [Archify](https://github.com/tt-a1i/archify).

Sources are tokenized by your installed PHP with its own `token_get_all(..., TOKEN_PARSE)`, so this package ships no PHP grammar. The analyzed project is never executed, included or autoloaded, and Composer is not used.

## Requirements

- Node.js 18 or later (no npm dependencies)
- PHP 8.0+ CLI with the tokenizer extension, on `PATH` or named by `ARCHIFY_PHP`

## Quick start

```sh
git clone https://github.com/Graf63/archify-php

# Folder dependency diagram (Archify architecture JSON IR)
node archify-php/bin/cli.mjs diagram path/to/project --out deps.architecture.json

# Render it with your Archify installation
node <archify>/bin/archify.mjs render architecture deps.architecture.json

# Raw facts in Archify Code Analysis' raw-facts format
node archify-php/bin/cli.mjs facts path/to/project --out facts.json
```

## Commands

| Command | Output |
| --- | --- |
| `diagram` | An Archify **architecture** diagram (`schema_version` 1): one component per folder, one connection per folder pair, labelled with the number of file-level dependencies. Test files, and files under `vendor/` and other generated paths, are left out unless `--include-tests` or `--include-generated` is given. |
| `facts` | Raw facts (`schema_version` 1) in the shape of Archify Code Analysis' `raw-facts` schema: files, dependencies, measured functions, unresolved counts and parse errors. `repository.snapshotId` is computed the way Archify does. Archify 3.4.0 does not list `php` among the schema's languages, so its validator rejects `repository.language`; every other check passes. |

> [!WARNING]
> `facts` includes each file's source text. `--no-source` leaves it out for private code; that output also fails Archify's schema, which requires the text.

## Options

| Option | Applies to | Meaning |
| --- | --- | --- |
| `--config file.json` | both | `include`, `exclude`, `roles` (`test`, `generated`) and `php.constantFiles`. |
| `--out file` | both | Write to a file instead of stdout. |
| `--no-source` | `facts` | Leave out each file's text. |
| `--depth 1` | `diagram` | Folder depth of a component. |
| `--max 20` | `diagram` | Components shown, by dependency traffic. |
| `--max-edges 30` | `diagram` | Heaviest connections shown. |
| `--include-generated` | `diagram` | Keep `vendor/` and other generated files. |
| `--include-tests` | `diagram` | Keep test files. Tests depend on most of the code, so they tend to turn the diagram into a single hub. |

Defaults: every `**/*.php` file, minus `node_modules`, `.git`, `_archive` and `coverage`.

### Path constants

Includes built from constants (`APP_PATH . 'file.php'`) resolve when the constant is declared with `const` or `define()` in an analyzed file. For constants declared in a file that is not analyzed (a config template, for instance), list it:

```json
{ "php": { "constantFiles": ["config/paths.dist.php"] } }
```

## Example: phpMyAdmin

[`examples/phpmyadmin.architecture.json`](examples/phpmyadmin.architecture.json) is the folder diagram of [phpMyAdmin](https://github.com/phpmyadmin/phpmyadmin) at commit `d65e47a` (2026-12-20), made with:

```sh
node bin/cli.mjs diagram phpmyadmin --depth 2 --out phpmyadmin.architecture.json
```

| Measure | Value |
| --- | --- |
| PHP files | 1,256 (773 source, 483 test) |
| Dependencies | 8,071: 7,303 class references and 745 function calls, all resolved; 23 includes, 22 of them with a computed path |
| Functions measured | 7,364 |
| Parse errors | 0 |
| `facts` run time | 5.2 s (Windows 11, PHP 8.3, Node 24) |
| Diagram | 20 busiest of 51 source folders; the 30 heaviest of the 134 connections between them |

Checked with Archify 3.4.0: the diagram renders with `archify render architecture`. The facts pass the `raw-facts` semantic checks and match Archify's `snapshotId`; the schema check fails only on `repository.language: "php"`, which the schema does not list.

## What it extracts

- **Includes**: `require`, `require_once`, `include`, `include_once`, with paths evaluated from literals, `__DIR__`, `dirname(__FILE__)` and declared constants. `__DIR__` is evaluated in the file that declares the constant. A variable path is recorded as `<computed>` and never guessed. Includes inside functions are `lazy`; those in the body of a top-level control statement are `conditional` (an include in the condition itself always runs and is not).
- **Class references**: `new`, `::`, `extends`, `implements`, `instanceof`, resolved through namespaces and `use` imports against classes declared in analyzed files. `X::class` is a name only and is marked `typeOnly`.
- **Function calls**: calls to global functions declared in other analyzed files, including PHP's namespace fallback. Unqualified calls resolve to top-level functions only.
- **Complexity**: functions, methods and closures, with cyclomatic complexity and nesting.

## Limits

- No type inference: method calls, dynamic class names (`new $class`), `call_user_func`, callable strings and magic methods are not resolved, so `calls` is empty.
- Composer and PSR-4 autoload maps are not read.
- A file that the installed PHP cannot parse is listed in `parse_errors` and contributes no dependencies.

## Safety

The Node side reads the files and sends their text as JSON on stdin to `src/extract.php`, run as `php -d memory_limit=1024M src/extract.php` with an argument array, no shell, and the helper's own folder as working directory. No repository value reaches the command line or environment. The run is bounded by a 180 s timeout and a 512 MB output cap.

## Development

```sh
npm test
```

## License

[MIT](LICENSE)
