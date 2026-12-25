# DashFrame

Import data, turn it into charts and dashboards, and work on them together with
an AI. DashFrame runs on your own computer, and your data stays there.

```sh
npx dashframe
```

This starts DashFrame and opens it in your browser at <http://127.0.0.1:3274>.
Run it again to reopen it, and press Ctrl+C to stop it.

**You need** Node.js 20.19 or newer, on macOS, Linux (glibc) or Windows x64. The first run also
downloads the local database, about 60 MB, from GitHub.

## Where things are kept

| What                                   | Where                      |
| -------------------------------------- | -------------------------- |
| Your project                           | `~/.DashFrame/web-project` |
| Encrypted connector passwords, and key | `~/.DashFrame/data`        |
| The local database program             | `~/.cache/convex/binaries` |

## From a terminal

With DashFrame running, the same command works with it:

```sh
npx dashframe import sales.csv   # add a CSV or JSON file as a table
npx dashframe help               # every command
npx dashframe serve --help       # port, project folder and other server options
```

Source, issues and documentation: <https://github.com/youhaowei/DashFrame>
