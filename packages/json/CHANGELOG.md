# @dashframe/json

## 0.1.1

### Patch Changes

- [#668](https://github.com/youhaowei/DashFrame/pull/668) [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e) Thanks [@youhaowei](https://github.com/youhaowei)! - Importing a JSON file keeps every value of a column that mixes types. Before, the first value set the type, so `"N/A"` or `"1,200"` in a number column became empty and `""` became 0. Such a column now arrives as text, and `""` in a number column as empty.

- Updated dependencies [[`9be5dac`](https://github.com/youhaowei/DashFrame/commit/9be5dace5606f2015db0a6994cf5c4d388cfd494), [`95b8661`](https://github.com/youhaowei/DashFrame/commit/95b86615b330c75621153bd74925c317773f778e), [`90fb99b`](https://github.com/youhaowei/DashFrame/commit/90fb99bf5b70b13651d7302ae9de2fd144862829), [`4567601`](https://github.com/youhaowei/DashFrame/commit/4567601e7685695ab1db809f6ecb348d4a04dd2a)]:
  - @dashframe/engine@0.2.0
  - @dashframe/engine-browser@0.2.0

## 0.1.0

Initial release of DashFrame JSON utilities.
