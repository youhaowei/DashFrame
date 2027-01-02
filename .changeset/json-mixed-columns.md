---
"@dashframe/engine": patch
"@dashframe/json": patch
"@dashframe/connector-local": patch
"@dashframe/connector-rest": patch
"@dashframe/server": patch
"@dashframe/web": patch
---

Importing a JSON file keeps every value of a column that mixes types. Before, the first value set the type, so `"N/A"` or `"1,200"` in a number column became empty and `""` became 0. Such a column now arrives as text, and `""` in a number column as empty.
