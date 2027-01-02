# @dashframe/connector-local

## 0.2.0

### Minor Changes

- [#643](https://github.com/youhaowei/DashFrame/pull/643) [`90fb99b`](https://github.com/youhaowei/DashFrame/commit/90fb99bf5b70b13651d7302ae9de2fd144862829) Thanks [@youhaowei](https://github.com/youhaowei)! - Import files up to 200 MB, such as an orders table with a few million rows. The page stays usable while a file is read and shows which file is importing.

- [#636](https://github.com/youhaowei/DashFrame/pull/636) [`4567601`](https://github.com/youhaowei/DashFrame/commit/4567601e7685695ab1db809f6ecb348d4a04dd2a) Thanks [@youhaowei](https://github.com/youhaowei)! - Import the files people actually have: Excel workbooks and TSV, semicolon-separated and non-UTF-8 CSV. Money, percentages and local dates such as `$1,240.50` and `03/14/2026` now arrive as numbers and dates instead of text.

### Patch Changes

- [#644](https://github.com/youhaowei/DashFrame/pull/644) [`9be5dac`](https://github.com/youhaowei/DashFrame/commit/9be5dace5606f2015db0a6994cf5c4d388cfd494) Thanks [@youhaowei](https://github.com/youhaowei)! - `dashframe import` lists the sheets of an Excel file that has several, and `--sheet` picks one.

- [#668](https://github.com/youhaowei/DashFrame/pull/668) [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e) Thanks [@youhaowei](https://github.com/youhaowei)! - Importing a JSON file keeps every value of a column that mixes types. Before, the first value set the type, so `"N/A"` or `"1,200"` in a number column became empty and `""` became 0. Such a column now arrives as text, and `""` in a number column as empty.

- Updated dependencies [[`9be5dac`](https://github.com/youhaowei/DashFrame/commit/9be5dace5606f2015db0a6994cf5c4d388cfd494), [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e), [`90fb99b`](https://github.com/youhaowei/DashFrame/commit/90fb99bf5b70b13651d7302ae9de2fd144862829), [`4567601`](https://github.com/youhaowei/DashFrame/commit/4567601e7685695ab1db809f6ecb348d4a04dd2a)]:
  - @dashframe/engine@0.2.0
  - @dashframe/json@0.1.1
  - @dashframe/csv@0.2.0
  - @dashframe/engine-browser@0.2.0
