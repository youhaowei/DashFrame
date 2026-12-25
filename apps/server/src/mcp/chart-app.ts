import { VIEW_BASE_CSS, VIEW_BRIDGE_SCRIPT } from "./view-shell";

export const CHART_APP_URI = "ui://dashframe/chart-v1.html";
export const DRAFT_APP_URI = "ui://dashframe/draft-v1.html";

const CHART_CSS = String.raw`
    [hidden] { display: none !important; }
    h1, h2, h3, p, figure, ul { margin: 0; padding: 0; }
    h1 { font-size: 16px; line-height: 1.35; font-weight: 650; overflow-wrap: anywhere; }
    .shell { display: grid; gap: 14px; }
    .muted { color: var(--muted); font-size: 12px; line-height: 1.5; }
    .state { padding: 28px 12px; text-align: center; }
    .btn { min-height: 32px; border: 0; border-radius: 8px; padding: 6px 12px; font-size: 13px; color: var(--ink); background: var(--panel); box-shadow: inset 0 0 0 1px var(--line); cursor: pointer; transition: background-color .15s; }
    .btn:hover:not(:disabled) { background: var(--line); }
    .btn.primary { color: var(--surface); background: var(--ink); box-shadow: none; }
    .btn.primary:hover:not(:disabled) { background: var(--ink); opacity: .88; }
    .btn:disabled { opacity: .5; cursor: default; }
    :focus-visible { outline: 2px solid var(--series-1); outline-offset: 2px; }
    .link-text { font-size: 12px; user-select: all; overflow-wrap: anywhere; }
    .plot { position: relative; }
    .plot svg { display: block; width: 100%; font-size: 11px; font-variant-numeric: tabular-nums; }
    .plot svg text { fill: var(--muted); }
    .legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-bottom: 6px; font-size: 12px; }
    .legend span, .tip div { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
    .key { flex: none; width: 10px; height: 10px; border-radius: 2px; }
    .tip { position: absolute; z-index: 2; top: 0; left: 0; max-width: 240px; display: grid; gap: 3px; padding: 7px 9px; border-radius: 8px; color: var(--ink); background: var(--surface); box-shadow: 0 0 0 1px var(--line), 0 4px 14px rgb(0 0 0 / 14%); font-size: 12px; pointer-events: none; }
    .tip b { font-weight: 600; font-variant-numeric: tabular-nums; }
    .notice { min-height: 120px; display: grid; place-items: center; padding: 16px; border-radius: 8px; background: var(--panel); color: var(--muted); font-size: 12px; line-height: 1.5; text-align: center; }
    .rows { max-height: 260px; overflow: auto; margin: 8px 0; }
    .rows table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .rows th, .rows td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: left; white-space: nowrap; }
    .rows th { position: sticky; top: 0; background: var(--surface); font-weight: 600; }
    .rows .num { text-align: right; font-variant-numeric: tabular-nums; }
    .bar-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }`;

/**
 * Draws a saved chart the way DashFrame does, from rows the server already
 * grouped. `showChart` takes one side of a tool result: `{ status: "ready",
 * chart, rows, ... }`, or `{ status: "unavailable", message }`.
 */
const CHART_SCRIPT = String.raw`
      var SVG = "http://www.w3.org/2000/svg";
      var PAGE = 500;
      var measureContext = document.createElement("canvas").getContext("2d");
      function el(tag, className, content) { var node = document.createElement(tag); if (className) node.className = className; if (content !== undefined) node.textContent = content; return node; }
      function mark(parent, tag, attributes, content) {
        var node = document.createElementNS(SVG, tag);
        Object.keys(attributes).forEach(function (key) { node.setAttribute(key, String(attributes[key])); });
        if (content !== undefined) node.textContent = content;
        parent.appendChild(node); return node;
      }
      function textWidth(value) { measureContext.font = "11px " + getComputedStyle(document.body).fontFamily; return measureContext.measureText(value).width; }
      function fit(value, width) {
        if (textWidth(value) <= width) return value;
        var size = value.length;
        while (size > 1 && textWidth(value.slice(0, size) + "…") > width) size--;
        return value.slice(0, size) + "…";
      }
      function numberText(value, format, compact) {
        if (!finite(value)) return "—";
        var style = format && (format.style === "currency" || format.style === "percent") ? format.style : "decimal";
        var decimals = format && finite(format.decimals) ? format.decimals : undefined;
        var options = { style: style, maximumFractionDigits: decimals === undefined ? 2 : decimals };
        if (style === "currency") options.currency = /^[A-Za-z]{3}$/.test(format.currency || "") ? format.currency : "USD";
        if (compact && style !== "percent") { options.notation = "compact"; options.minimumFractionDigits = 0; options.maximumFractionDigits = 2; }
        else if (compact) options.maximumFractionDigits = 1;
        else options.minimumFractionDigits = decimals === undefined ? (style === "decimal" ? 0 : 2) : decimals;
        return new Intl.NumberFormat("en-US", options).format(value);
      }
      // The coarsest wording that still tells the dates apart.
      function dateFormatter(times) {
        var day = times.every(function (time) { return time % 86400000 === 0; });
        var month = day && times.every(function (time) { return new Date(time).getUTCDate() === 1; });
        var year = month && times.every(function (time) { return new Date(time).getUTCMonth() === 0; });
        var options = { timeZone: "UTC", year: "numeric" };
        if (!year) options.month = "short";
        if (!month) options.day = "numeric";
        if (!day) { options.hour = "numeric"; options.minute = "2-digit"; }
        var format = new Intl.DateTimeFormat("en-US", options);
        return function (time) { return format.format(new Date(time)); };
      }
      function channelText(channel, rows) {
        if (channel.kind === "date") { var dates = dateFormatter(rows.map(function (row) { return row[channel.column]; }).filter(finite)); return function (value) { return finite(value) ? dates(value) : "No date"; }; }
        if (channel.kind === "number") return function (value) { return numberText(value, channel.format, false); };
        return function (value) { return value === null || value === undefined ? "No value" : String(value); };
      }
      function unique(values) { return Array.from(new Set(values)); }
      function ticks(low, high, count) {
        var span = high - low || 1; var raw = span / count; var power = Math.pow(10, Math.floor(Math.log10(raw))); var ratio = raw / power;
        var step = power * (ratio >= 7.5 ? 10 : ratio >= 3.5 ? 5 : ratio >= 1.5 ? 2 : 1);
        var first = Math.floor(low / step + 1e-9); var last = Math.ceil(high / step - 1e-9); if (first === last) last = first + 1;
        var values = []; for (var i = first; i <= last; i++) values.push(Number((i * step).toPrecision(12))); return values;
      }
      function extent(values) { var low = Infinity; var high = -Infinity; values.forEach(function (value) { if (value < low) low = value; if (value > high) high = value; }); return low === Infinity ? [0, 1] : [low, high]; }
      function compareValues(a, b) { if (a === null || a === undefined) return 1; if (b === null || b === undefined) return -1; return a < b ? -1 : a > b ? 1 : 0; }
      function seriesOf(chart, rows) {
        if (!chart.color) return [{ value: undefined, label: "", color: "var(--series-1)", soft: false }];
        var label = channelText(chart.color, rows);
        var ascending = unique(rows.map(function (row) { var value = row[chart.color.column]; return value === undefined ? null : value; })).sort(compareValues);
        var chosen = new Map((chart.seriesColors || []).map(function (entry) { return [entry.value, entry.color]; }));
        var series = ascending.map(function (value, index) {
          var pick = chosen.get(String(value)) || ""; var slot = /^(solid|soft)-([1-8])$/.exec(pick); var color = "var(--series-" + (index % 8 + 1) + ")";
          if (slot) color = "var(--series-" + slot[2] + ")"; else if (pick === "neutral") color = "var(--series-neutral)"; else if (/^#[0-9a-f]{6}$/i.test(pick)) color = pick;
          return { value: value, label: label(value), color: color, soft: Boolean(slot && slot[1] === "soft") };
        });
        var order = chart.seriesOrder || []; var rank = function (item) { var at = order.indexOf(String(item.value)); return at < 0 ? order.length : at; };
        return order.length ? series.slice().sort(function (a, b) { return rank(a) - rank(b); }) : series;
      }
      function key(color) { var swatch = el("i", "key"); swatch.style.background = color; return swatch; }
      function legend(root, series) { if (series.length < 2 && !series[0].label) return; var list = el("div", "legend"); series.forEach(function (item) { var entry = el("span"); entry.appendChild(key(item.color)); entry.appendChild(document.createTextNode(item.label)); list.appendChild(entry); }); root.appendChild(list); }
      function paint(item, property) { var style = {}; style[property] = item.color; if (item.soft) { if (property === "fill") { style["fill-opacity"] = .2; style.stroke = item.color; } else style["stroke-dasharray"] = "5 3"; } return style; }
      // Rows for one position along the base axis, stacked in series order.
      function stacks(chart, rows, series, base, measure) {
        var groups = new Map();
        rows.forEach(function (row) { var at = row[base] === undefined ? null : row[base]; if (!groups.has(at)) groups.set(at, []); groups.get(at).push(row); });
        return Array.from(groups.entries()).map(function (group) {
          var up = 0; var down = 0; var parts = [];
          series.forEach(function (item) {
            group[1].forEach(function (row) {
              if (chart.color && (row[chart.color.column] === undefined ? null : row[chart.color.column]) !== item.value) return;
              var value = row[measure]; if (!finite(value)) return;
              var from = value < 0 ? down : up; var to = from + value; if (value < 0) down = to; else up = to;
              parts.push({ item: item, value: value, from: from, to: to });
            });
          });
          return { at: group[0], parts: parts, low: down, high: up };
        });
      }
      function tooltip(plot, svg, locate) {
        var tip = el("div", "tip"); tip.hidden = true; plot.appendChild(tip);
        function hide() { tip.hidden = true; }
        svg.addEventListener("pointermove", function (event) {
          var box = svg.getBoundingClientRect(); var hit = locate(event.clientX - box.left, event.clientY - box.top); if (!hit) return hide();
          clear(tip); tip.appendChild(el("span", "", hit.title));
          hit.lines.slice(0, 10).forEach(function (line) { var row = el("div"); if (line.color) row.appendChild(key(line.color)); row.appendChild(document.createTextNode(line.label + " ")); row.appendChild(el("b", "", line.value)); tip.appendChild(row); });
          if (hit.lines.length > 10) tip.appendChild(el("span", "muted", "and " + (hit.lines.length - 10) + " more"));
          tip.hidden = false;
          var top = box.top - plot.getBoundingClientRect().top + hit.y - tip.offsetHeight / 2; var left = hit.x + 12; if (left + tip.offsetWidth > box.width) left = Math.max(0, hit.x - tip.offsetWidth - 12);
          tip.style.transform = "translate(" + left + "px," + Math.max(0, Math.min(top, plot.offsetHeight - tip.offsetHeight)) + "px)";
        }, { passive: true });
        svg.addEventListener("pointerleave", hide, { passive: true });
      }
      function measureAxis(svg, scale, values, format, from, to, edge, horizontal) {
        values.forEach(function (value) {
          var at = scale(value);
          mark(svg, "line", horizontal ? { x1: at, x2: at, y1: from, y2: to, stroke: "var(--line)" } : { x1: from, x2: to, y1: at, y2: at, stroke: "var(--line)" });
          mark(svg, "text", horizontal ? { x: at, y: edge, "text-anchor": "middle" } : { x: edge, y: at + 4, "text-anchor": "end" }, numberText(value, format, true));
        });
      }
      // Slanted labels add to the chart's height, so that two charts side by
      // side draw equal values equally tall.
      // Labels that fit: as they are, then slanted, then only some of them.
      function categoryAxis(svg, labels, position, step, y) {
        var widest = Math.max.apply(Math, labels.map(textWidth).concat([0])); var slant = widest > step - 6; var every = slant ? Math.ceil(15 / step) : 1;
        labels.forEach(function (label, index) {
          if (index % every) return; var x = position(index); var short = slant ? fit(label, 90) : label;
          var node = mark(svg, "text", slant ? { x: x + 4, y: y, "text-anchor": "end", transform: "rotate(-40 " + (x + 4) + " " + y + ")" } : { x: x, y: y, "text-anchor": "middle" }, short);
          if (short !== label) mark(node, "title", {}, label);
        });
      }
      function categoryMargin(labels, step) { var widest = Math.max.apply(Math, labels.map(textWidth).concat([0])); return widest > step - 6 ? Math.min(90, widest) * .65 + 24 : 26; }
      function barPath(x, y, width, height, end) {
        var r = Math.min(3, width / 2, height / 2); var right = x + width; var bottom = y + height;
        if (end === "top") return "M" + x + "," + bottom + "V" + (y + r) + "Q" + x + "," + y + " " + (x + r) + "," + y + "H" + (right - r) + "Q" + right + "," + y + " " + right + "," + (y + r) + "V" + bottom + "Z";
        if (end === "bottom") return "M" + x + "," + y + "V" + (bottom - r) + "Q" + x + "," + bottom + " " + (x + r) + "," + bottom + "H" + (right - r) + "Q" + right + "," + bottom + " " + right + "," + (bottom - r) + "V" + y + "Z";
        if (end === "right") return "M" + x + "," + y + "H" + (right - r) + "Q" + right + "," + y + " " + right + "," + (y + r) + "V" + (bottom - r) + "Q" + right + "," + bottom + " " + (right - r) + "," + bottom + "H" + x + "Z";
        if (end === "left") return "M" + right + "," + y + "H" + (x + r) + "Q" + x + "," + y + " " + x + "," + (y + r) + "V" + (bottom - r) + "Q" + x + "," + bottom + " " + (x + r) + "," + bottom + "H" + right + "Z";
        return "M" + x + "," + y + "H" + right + "V" + bottom + "H" + x + "Z";
      }
      function drawBars(plot, chart, rows, series, width, height) {
        var sideways = chart.type === "barX"; var base = sideways ? chart.y : chart.x; var measure = sideways ? chart.x : chart.y;
        var groups = stacks(chart, rows, series, base.column, measure.column); if (base.kind === "date") groups.sort(function (a, b) { return compareValues(a.at, b.at); });
        var label = channelText(base, rows); var labels = groups.map(function (group) { return label(group.at); });
        var range = extent(groups.flatMap(function (group) { return [group.low, group.high, 0]; }));
        var tickValues = ticks(range[0], range[1], sideways ? Math.max(2, Math.min(4, width / 110)) : 4); var low = tickValues[0]; var high = tickValues[tickValues.length - 1];
        var stacked = Boolean(chart.color);
        var margin = { top: 12, right: 16, bottom: 26, left: 12 };
        if (sideways) { margin.left = Math.min(width * .35, Math.max.apply(Math, labels.map(textWidth).concat([0]))) + 10; height = Math.max(120, groups.length * 26 + margin.top + margin.bottom); margin.right = Math.max(16, textWidth(numberText(high, measure.format, true)) / 2 + 2); }
        else { margin.left = Math.max.apply(Math, tickValues.map(function (value) { return textWidth(numberText(value, measure.format, true)); })) + 10; margin.bottom = categoryMargin(labels, (width - margin.left - margin.right) / (groups.length || 1)); height += margin.bottom - 26; }
        var inner = { width: width - margin.left - margin.right, height: height - margin.top - margin.bottom };
        var svg = mark(plot, "svg", { viewBox: "0 0 " + width + " " + height, height: height, role: "img", "aria-label": chart.name });
        var scale = sideways ? function (value) { return margin.left + (value - low) / (high - low) * inner.width; } : function (value) { return margin.top + inner.height - (value - low) / (high - low) * inner.height; };
        var band = (sideways ? inner.height : inner.width) / (groups.length || 1); var thick = Math.min(28, band * .72);
        var center = function (index) { return (sideways ? margin.top : margin.left) + band * (index + .5); };
        if (sideways) measureAxis(svg, scale, tickValues, measure.format, margin.top, margin.top + inner.height, height - 8, true);
        else measureAxis(svg, scale, tickValues, measure.format, margin.left, width - margin.right, margin.left - 8, false);
        groups.forEach(function (group, index) {
          group.parts.forEach(function (part) {
            var a = scale(part.from); var b = scale(part.to); var start = Math.min(a, b); var length = Math.abs(a - b); var side = center(index) - thick / 2;
            var end = stacked ? "" : sideways ? (part.value < 0 ? "left" : "right") : part.value < 0 ? "bottom" : "top";
            mark(svg, "path", Object.assign({ d: sideways ? barPath(start, side, length, thick, end) : barPath(side, start, thick, length, end) }, paint(part.item, "fill")));
          });
          if (sideways) { var short = fit(labels[index], margin.left - 10); var node = mark(svg, "text", { x: margin.left - 8, y: center(index) + 4, "text-anchor": "end" }, short); if (short !== labels[index]) mark(node, "title", {}, labels[index]); }
        });
        if (!sideways) categoryAxis(svg, labels, center, band, margin.top + inner.height + 16);
        var measureText = channelText(measure, rows);
        tooltip(plot, svg, function (x, y) {
          var index = Math.floor(((sideways ? y - margin.top : x - margin.left)) / band); var group = groups[index]; if (!group) return null;
          return { x: sideways ? scale(group.high) : center(index), y: sideways ? center(index) : scale(group.high), title: labels[index], lines: group.parts.map(function (part) { return { color: stacked ? part.item.color : "", label: stacked ? part.item.label : measure.label, value: measureText(part.value) }; }) };
        });
      }
      function baseScale(channel, rows, from, to) {
        if (channel.kind === "category") {
          var values = unique(rows.map(function (row) { return row[channel.column] === undefined ? null : row[channel.column]; })); var step = (to - from) / (values.length || 1); var slots = new Map(values.map(function (value, index) { return [value, index]; }));
          return { values: values, step: step, at: function (value) { return from + step * ((slots.get(value === undefined ? null : value) || 0) + .5); } };
        }
        var range = extent(rows.map(function (row) { return row[channel.column]; }).filter(finite)); var span = range[1] - range[0];
        return { range: range, at: function (value) { return span ? from + (value - range[0]) / span * (to - from) : (from + to) / 2; } };
      }
      function baseAxis(svg, channel, rows, scale, y, from, to) {
        var label = channelText(channel, rows);
        if (scale.values) return categoryAxis(svg, scale.values.map(label), function (index) { return scale.at(scale.values[index]); }, scale.step, y);
        var room = Math.max(2, Math.floor((to - from) / 90)); var shown;
        if (channel.kind === "date") { var all = unique(rows.map(function (row) { return row[channel.column]; }).filter(finite)).sort(function (a, b) { return a - b; }); var every = Math.max(1, Math.ceil(all.length / room)); shown = all.filter(function (_, index) { return index % every === 0; }); }
        else shown = ticks(scale.range[0], scale.range[1], Math.min(6, room)).filter(function (value) { return value >= scale.range[0] && value <= scale.range[1]; });
        shown.forEach(function (value) { var x = scale.at(value); mark(svg, "text", { x: x, y: y, "text-anchor": x - from < 24 ? "start" : to - x < 24 ? "end" : "middle" }, channel.kind === "date" ? label(value) : numberText(value, channel.format, true)); });
      }
      function drawPoints(plot, chart, rows, series, width, height) {
        var area = chart.type === "areaY"; var dots = chart.type === "dot"; var x = chart.x; var y = chart.y;
        var placed = rows.filter(function (row) { return x.kind === "category" || finite(row[x.column]); }); rows = placed.filter(function (row) { return finite(row[y.column]); });
        var seriesRows = function (item, from) { var own = (from || rows).filter(function (row) { return !chart.color || (row[chart.color.column] === undefined ? null : row[chart.color.column]) === item.value; }); return x.kind === "category" ? own : own.sort(function (a, b) { return a[x.column] - b[x.column]; }); };
        var groups = area ? stacks(chart, rows, series, x.column, y.column).sort(function (a, b) { return x.kind === "category" ? 0 : compareValues(a.at, b.at); }) : [];
        var range = extent(area ? groups.flatMap(function (group) { return [group.low, group.high, 0]; }) : rows.map(function (row) { return row[y.column]; }));
        var tickValues = ticks(range[0], range[1], 4); var low = tickValues[0]; var high = tickValues[tickValues.length - 1];
        var margin = { top: 12, right: 16, bottom: 26, left: Math.max.apply(Math, tickValues.map(function (value) { return textWidth(numberText(value, y.format, true)); })) + 10 };
        var horizontal = baseScale(x, placed, margin.left + (dots ? 8 : 0), width - margin.right);
        if (horizontal.values) margin.bottom = categoryMargin(horizontal.values.map(channelText(x, rows)), horizontal.step); height += margin.bottom - 26;
        var bottom = height - margin.bottom; var vertical = function (value) { return bottom - (value - low) / (high - low) * (bottom - margin.top); };
        var svg = mark(plot, "svg", { viewBox: "0 0 " + width + " " + height, height: height, role: "img", "aria-label": chart.name });
        measureAxis(svg, vertical, tickValues, y.format, margin.left, width - margin.right, margin.left - 8, false);
        baseAxis(svg, x, placed, horizontal, bottom + 16, margin.left, width - margin.right);
        var xText = channelText(x, rows); var yText = channelText(y, rows); var points = [];
        if (area) {
          // A series with no row at a position still has a thickness of zero there.
          series.forEach(function (item, order) {
            var edge = groups.map(function (group) { var below = 0; group.parts.forEach(function (part) { if (series.indexOf(part.item) < order) below = part.to; }); var own = group.parts.filter(function (part) { return part.item === item; }); return { x: horizontal.at(group.at), from: own.length ? own[0].from : below, to: own.length ? own[own.length - 1].to : below }; });
            if (!edge.length) return;
            var line = edge.map(function (point) { return point.x + "," + vertical(point.to); }).concat(edge.slice().reverse().map(function (point) { return point.x + "," + vertical(point.from); }));
            var soft = chart.areaFill !== "solid";
            mark(svg, "polygon", Object.assign({ points: line.join(" ") }, soft ? { fill: item.color, "fill-opacity": .22 } : paint(item, "fill")));
            if (soft) mark(svg, "polyline", Object.assign({ points: edge.map(function (point) { return point.x + "," + vertical(point.to); }).join(" "), fill: "none", "stroke-width": 1.5, "stroke-linejoin": "round" }, paint(item, "stroke")));
          });
        } else series.forEach(function (item) {
          if (dots) return;
          // A missing value breaks the line, so it never reads as measured.
          var runs = [[]]; seriesRows(item, placed).forEach(function (row) { if (finite(row[y.column])) runs[runs.length - 1].push(row); else runs.push([]); });
          runs.forEach(function (own) {
            if (!own.length) return;
            if (own.length === 1) mark(svg, "circle", { cx: horizontal.at(own[0][x.column]), cy: vertical(own[0][y.column]), r: 3, fill: item.color });
            else mark(svg, "polyline", Object.assign({ points: own.map(function (row) { return horizontal.at(row[x.column]) + "," + vertical(row[y.column]); }).join(" "), fill: "none", "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, paint(item, "stroke")));
          });
        });
        series.forEach(function (item) { seriesRows(item).forEach(function (row) { points.push({ x: horizontal.at(row[x.column]), y: vertical(row[y.column]), row: row, item: item }); }); });
        if (dots) {
          var largest = chart.size ? extent(rows.map(function (row) { return row[chart.size.column]; }).filter(finite))[1] : 0;
          points.forEach(function (point) { var size = chart.size ? point.row[chart.size.column] : 0; var r = largest > 0 && size > 0 ? 2 + 10 * Math.sqrt(size / largest) : 3; mark(svg, "circle", { cx: point.x, cy: point.y, r: r, fill: point.item.color, "fill-opacity": .65 }); });
        }
        var cursor = mark(svg, "circle", { r: 4, fill: "none", stroke: "var(--ink)", "stroke-width": 1.5, visibility: "hidden" });
        svg.addEventListener("pointerleave", function () { cursor.setAttribute("visibility", "hidden"); }, { passive: true });
        tooltip(plot, svg, function (px, py) {
          var nearest = null; var best = Infinity;
          points.forEach(function (point) { var dx = point.x - px; var dy = point.y - py; var far = dots ? dx * dx + dy * dy : Math.abs(dx) * 1000 + Math.abs(dy); if (far < best) { best = far; nearest = point; } });
          if (!nearest || (dots && best > 900)) { cursor.setAttribute("visibility", "hidden"); return null; }
          if (!area) { cursor.setAttribute("cx", nearest.x); cursor.setAttribute("cy", nearest.y); cursor.setAttribute("visibility", "visible"); }
          var name = function (point) { return chart.color ? point.item.label : y.label; };
          if (dots) { var lines = [{ color: chart.color ? nearest.item.color : "", label: name(nearest), value: yText(nearest.row[y.column]) }]; if (chart.size) lines.push({ color: "", label: chart.size.label, value: channelText(chart.size, rows)(nearest.row[chart.size.column]) }); return { x: nearest.x, y: nearest.y, title: x.label + " " + xText(nearest.row[x.column]), lines: lines }; }
          return { x: nearest.x, y: area ? py : nearest.y, title: xText(nearest.row[x.column]), lines: points.filter(function (point) { return point.x === nearest.x; }).map(function (point) { return { color: chart.color ? point.item.color : "", label: name(point), value: yText(point.row[y.column]) }; }) };
        });
      }
      function rowTable(chart, rows) {
        var wrap = el("div", "rows"); wrap.tabIndex = 0; wrap.setAttribute("role", "region"); wrap.setAttribute("aria-label", chart.name + ", data"); var table = el("table"); var channels = [chart.x, chart.color, chart.y, chart.size].filter(Boolean); var head = el("tr"); var body = el("tbody");
        channels.forEach(function (channel) { head.appendChild(el("th", channel.kind === "number" ? "num" : "", channel.label)); });
        var formats = channels.map(function (channel) { return channelText(channel, rows); });
        rows.slice(0, 200).forEach(function (row) { var line = el("tr"); channels.forEach(function (channel, index) { line.appendChild(el("td", channel.kind === "number" ? "num" : "", formats[index](row[channel.column]))); }); body.appendChild(line); });
        var header = el("thead"); header.appendChild(head); table.appendChild(header); table.appendChild(body); wrap.appendChild(table);
        if (rows.length > 200) wrap.appendChild(el("p", "muted", "First 200 of " + numberText(rows.length) + " rows."));
        return wrap;
      }
      async function allRows(side) {
        var rows = side.rows.slice();
        while (rows.length < side.totalCount) {
          var result = await callTool("query_data_frame", { dataFrameId: side.dataFrameId, offset: rows.length, limit: PAGE });
          var page = record(result) && record(result.structuredContent) ? result.structuredContent : {};
          if (page.status !== "ready" || !Array.isArray(page.rows) || !page.rows.length) throw new Error("The rest of this chart's data could not be loaded. Ask for the chart again.");
          rows = rows.concat(page.rows);
        }
        var dates = [side.chart.x, side.chart.y, side.chart.color, side.chart.size].filter(function (channel) { return channel && channel.kind === "date"; });
        if (!dates.length) return rows;
        return rows.map(function (row) {
          var copy = Object.assign({}, row);
          dates.forEach(function (channel) { copy[channel.column] = epoch(row[channel.column]); });
          return copy;
        });
      }
      /** Fills root with the chart; returns its data table's toggle, if any. */
      function showChart(root, side, height) {
        clear(root);
        if (!record(side) || side.status !== "ready") { root.appendChild(el("p", "notice", text(record(side) ? side.message : "", "This chart can't be shown here."))); return Promise.resolve(null); }
        var chart = side.chart;
        return allRows(side).then(function (rows) {
          if (!rows.length) { root.appendChild(el("p", "notice", "This chart has no data yet.")); return null; }
          var series = seriesOf(chart, rows); var plot = el("div", "plot"); var drawn = 0;
          if (chart.legend !== "hide") legend(root, series); root.appendChild(plot);
          function draw() {
            var width = Math.floor(plot.clientWidth); if (!width || width === drawn) return; drawn = width; clear(plot);
            (chart.type === "barY" || chart.type === "barX" ? drawBars : drawPoints)(plot, chart, rows, series, width, height);
          }
          draw();
          // A replaced chart is resized to nothing as it leaves the page.
          var observer = new ResizeObserver(function () { if (plot.isConnected) draw(); else observer.disconnect(); }); observer.observe(plot);
          var table = null;
          return function () { if (table) { table.remove(); table = null; } else { table = rowTable(chart, rows); root.appendChild(table); } return Boolean(table); };
        }).catch(function (reason) { clear(root); root.appendChild(el("p", "notice", reason instanceof Error ? reason.message : "This chart could not be drawn.")); return null; });
      }
      function dataButton(toggle, name) {
        var button = el("button", "btn", "Show data"); button.type = "button"; button.setAttribute("aria-label", "Show data for " + name); button.setAttribute("aria-expanded", "false");
        button.addEventListener("click", function () { var open = toggle(); button.textContent = open ? "Hide data" : "Show data"; button.setAttribute("aria-label", button.textContent + " for " + name); button.setAttribute("aria-expanded", String(open)); }); return button;
      }
      // Without a client that opens links, the address itself is the way there.
      function linkControl(url, label, primary) {
        if (!url) return null;
        if (!canOpenLinks()) { var plain = el("span", "muted link-text", url); return plain; }
        var button = el("button", "btn" + (primary ? " primary" : ""), label); button.type = "button";
        button.addEventListener("click", function () { openLink(url).catch(function () { button.replaceWith(el("span", "muted link-text", url)); }); }); return button;
      }`;

function page(title: string, css: string, body: string, script: string) {
  return String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <style>${VIEW_BASE_CSS}${CHART_CSS}${css}
  </style>
</head>
<body>
  <main class="shell" id="root">${body}</main>
  <script>
    (function () {
      "use strict";
${VIEW_BRIDGE_SCRIPT}
${CHART_SCRIPT}
${script}
    }());
  </script>
</body>
</html>`;
}

/** One saved or drafted chart. */
export const CHART_APP_HTML = page(
  "DashFrame chart",
  "",
  String.raw`<p class="muted state" role="status">Loading the chart&hellip;</p>`,
  String.raw`
      var root = document.getElementById("root");
      var latest = null;
      function render(output) {
        latest = output; clear(root);
        if (!record(output)) { root.appendChild(el("p", "notice", "This chart can't be shown here.")); return; }
        var head = el("header"); head.appendChild(el("h1", "", text(output.name, "DashFrame chart")));
        if (output.draftId) head.appendChild(el("p", "muted", "From a draft that is not published yet"));
        if (record(output.chart)) { var ends = output.chart.type === "barX" ? [output.chart.x, output.chart.y] : [output.chart.y, output.chart.x]; var axes = ends[0].label + " by " + ends[1].label; if (axes.toLowerCase() !== text(output.name, "").toLowerCase()) head.appendChild(el("p", "muted", axes)); }
        root.appendChild(head);
        var figure = el("div"); var actions = el("div", "bar-actions"); root.appendChild(figure); root.appendChild(actions);
        var link = linkControl(output.url, output.draftId ? "Review in DashFrame" : "Open in DashFrame", false);
        showChart(figure, output, 260).then(function (toggle) { if (toggle) actions.appendChild(dataButton(toggle, output.name)); if (link) actions.appendChild(link); });
      }
      // What a client can do is known only once it answers.
      connectView("dashframe-chart", render, function () { if (latest) render(latest); });`,
);

/** A draft's changes, for the person to judge without leaving the chat. */
export const DRAFT_APP_HTML = page(
  "DashFrame draft",
  String.raw`
    .change { display: grid; gap: 8px; padding-top: 14px; border-top: 1px solid var(--line); }
    .change h2 { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
    .change h2 .muted { font-weight: 400; }
    .sides { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); }
    .sides > div { min-width: 0; }
    .sides h3 { margin-bottom: 6px; color: var(--muted); font-size: 11px; font-weight: 600; }
    .note { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.55; }
    .list { display: grid; gap: 6px; list-style: none; font-size: 13px; line-height: 1.5; }
    .alert { padding: 8px 10px; border-radius: 8px; color: var(--stale); background: var(--stale-soft); font-size: 12px; line-height: 1.5; }
    .feedback { display: grid; gap: 6px; padding-top: 14px; border-top: 1px solid var(--line); }
    label { font-size: 12px; font-weight: 600; }
    textarea { width: 100%; min-height: 60px; resize: vertical; border: 0; border-radius: 8px; padding: 8px 10px; font: inherit; font-size: 13px; color: var(--ink); background: var(--panel); box-shadow: inset 0 0 0 1px var(--line); }
    .btn { justify-self: start; }`,
  String.raw`<p class="muted state" role="status">Loading the draft&hellip;</p>`,
  String.raw`
      var root = document.getElementById("root");
      var latest = null;
      var written = "";
      var refreshing = false;
      var KINDS = { dataSource: "Data source", dataTable: "Table", insight: "Insight", visualization: "Chart", dashboard: "Dashboard" };
      var CHANGES = { create: "New", update: "Changed", delete: "Removed" };
      function side(parent, label, fill) { var box = el("div"); if (label) box.appendChild(el("h3", "", label)); parent.appendChild(box); return fill(box); }
      function heading(parent, name, detail) { var title = el("h2", "", name); if (detail) title.appendChild(el("span", "muted", detail)); parent.appendChild(title); }
      function renderChartChange(change) {
        var section = el("section", "change"); heading(section, change.name, CHANGES[change.change]);
        var sides = el("div", "sides"); section.appendChild(sides); var both = change.before && change.after;
        [["Before", change.before], ["After", change.after]].forEach(function (entry) {
          if (!entry[1]) return;
          // A removed chart has only a Before, which must not read as new.
          side(sides, both || entry[0] === "Before" ? entry[0] : "", function (box) {
            var figure = el("div"); box.appendChild(figure);
            return showChart(figure, entry[1], 200).then(function (toggle) { if (toggle) box.appendChild(dataButton(toggle, change.name + (both ? ", " + entry[0].toLowerCase() : ""))); });
          });
        });
        return section;
      }
      function renderNote(note) {
        var section = el("section", "change"); heading(section, note.before === undefined ? "New note" : note.after === undefined ? "Removed note" : "Changed note", note.dashboard);
        var sides = el("div", "sides"); section.appendChild(sides); var both = note.before !== undefined && note.after !== undefined;
        if (note.before !== undefined) side(sides, both ? "Before" : "", function (box) { box.appendChild(el("p", "note", note.before || "Empty note")); });
        if (note.after !== undefined) side(sides, both ? "After" : "", function (box) { box.appendChild(el("p", "note", note.after || "Empty note")); });
        return section;
      }
      // Not a form: clients sandbox views without permission to submit one.
      function feedbackForm(output) {
        var form = el("section", "feedback"); var label = el("label", "", "What should change?"); label.htmlFor = "feedback"; var box = el("textarea"); box.id = "feedback"; box.maxLength = 2000; box.value = written;
        var send = el("button", "btn", "Ask for changes"); send.type = "button"; send.disabled = !written.trim(); var status = el("p", "muted"); status.setAttribute("role", "status");
        box.addEventListener("input", function () { written = box.value; send.disabled = !written.trim(); });
        form.appendChild(label); form.appendChild(box); form.appendChild(send); form.appendChild(status);
        send.addEventListener("click", function () {
          send.disabled = true; status.textContent = "";
          sendMessage("About the DashFrame draft \"" + output.title + "\" (" + output.draftId + "): " + written.trim() + "\n\nPlease change that same draft, then show it to me again.")
            .then(function () { written = ""; box.value = ""; status.textContent = "Added to the conversation."; }, function () { send.disabled = false; status.textContent = "This chat client doesn't accept messages from here. Type it in the chat instead."; });
        });
        return form;
      }
      async function refresh() {
        if (!latest || refreshing) return; refreshing = true; var button = document.getElementById("refresh"); if (button) { button.disabled = true; button.textContent = "Checking…"; }
        try { var result = await callTool("show_draft", { draftId: latest.draftId }); if (record(result) && record(result.structuredContent)) render(result.structuredContent); else throw new Error(); }
        catch (_) { if (button) { button.disabled = false; button.textContent = "Couldn't check. Try again"; } }
        finally { refreshing = false; }
      }
      function render(output) {
        clear(root);
        if (!record(output) || typeof output.draftId !== "string") { root.appendChild(el("p", "notice", "This draft can't be shown here.")); return; }
        latest = output;
        if (output.status === "closed") { root.appendChild(el("p", "notice", output.message)); return; }
        var head = el("header"); head.appendChild(el("h1", "", output.title)); head.appendChild(el("p", "muted", "Draft, not published yet")); root.appendChild(head);
        if (output.blocked) root.appendChild(el("p", "alert", output.blocked));
        output.charts.forEach(function (change) { root.appendChild(renderChartChange(change)); });
        if (output.moreCharts) root.appendChild(el("p", "muted", output.moreCharts + (output.moreCharts === 1 ? " more chart changes" : " more charts change") + ". See " + (output.moreCharts === 1 ? "it" : "them") + " in DashFrame."));
        output.notes.forEach(function (note) { root.appendChild(renderNote(note)); });
        if (output.changes.length) {
          var section = el("section", "change"); heading(section, output.charts.length || output.notes.length ? "Also in this draft" : "In this draft"); var list = el("ul", "list");
          output.changes.forEach(function (change) { var item = el("li", "", (KINDS[change.kind] || "Item") + " " + change.name + " "); item.appendChild(el("span", "muted", change.steps.join("; "))); list.appendChild(item); });
          section.appendChild(list); root.appendChild(section);
        }
        if (output.openFeedback.length) { var waiting = el("section", "change"); heading(waiting, "Your comments still waiting for a reply"); var comments = el("ul", "list"); output.openFeedback.forEach(function (comment) { comments.appendChild(el("li", "", comment)); }); waiting.appendChild(comments); root.appendChild(waiting); }
        root.appendChild(feedbackForm(output));
        var actions = el("div", "bar-actions"); var link = linkControl(output.url, "Review and publish in DashFrame", true); if (link) actions.appendChild(link);
        var again = el("button", "btn", "Refresh"); again.type = "button"; again.id = "refresh"; again.addEventListener("click", refresh); actions.appendChild(again); root.appendChild(actions);
        root.appendChild(el("p", "muted", output.url ? "Publishing happens only in DashFrame, by you." : "Only you can publish it. Open Drafts in DashFrame to do that."));
      }
      connectView("dashframe-draft", render, function () { if (latest) render(latest); });`,
);
