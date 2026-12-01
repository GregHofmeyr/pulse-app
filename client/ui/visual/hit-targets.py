#!/usr/bin/env python3
# The bars' click areas against their buttons, in WebKitGTK (the Linux app's engine), offscreen: no window shows.
# For each stage width it loads the visual harness's `call` view (a voice stage in a call beside its chat panel) with
# `probe`, which checks in the page that every bar button is what elementFromPoint finds at its centre, lies inside
# the boxes that clip it, and that Go Live stays on one line; then it moves a real pointer (through WebKitGTK's own
# input path) to each button's centre and checks the page saw it over that button. Exits 1 on any failure.
#
#   just visual            (the harness, on http://localhost:14727/visual/)
#   python3 client/ui/visual/hit-targets.py [--port 14727] [--widths 240,280,320,380,450,520,700] [--chat 360]
#
# Needs PyGObject with WebKit2 4.1 (the webkit2gtk-4.1 package the app builds against). WEBKIT_DISABLE_DMABUF_RENDERER
# is set: an offscreen view has no GL context for the DMA-BUF renderer.
import argparse
import json
import os
import sys

os.environ.setdefault('WEBKIT_DISABLE_DMABUF_RENDERER', '1')
import gi  # noqa: E402

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument('--port', default='14727')
ap.add_argument('--widths', default='240,280,320,380,450,520,700')
ap.add_argument('--chat', default='360')
args = ap.parse_args()
widths = [int(w) for w in args.widths.split(',')]

win = Gtk.OffscreenWindow()
view = WebKit2.WebView()
win.add(view)
failed = False
pending = list(widths)

BUTTONS = """JSON.stringify([...document.querySelectorAll('.controls > button, .head button')]
  .map((el) => [el, el.getBoundingClientRect()]).filter(([, r]) => r.width && r.height)
  .map(([el, r]) => ({ name: el.getAttribute('aria-label') || el.textContent.trim(), x: r.left + r.width / 2, y: r.top + r.height / 2 })))"""
WATCH = "window.__over = null; addEventListener('pointerover', (e) => { window.__over = e.target.closest('button') }, true); 'ok'"
OVER = "(() => { const o = window.__over; return o ? (o.getAttribute('aria-label') || o.textContent.trim()) : 'nothing' })()"


def js(code, then):
    def done(v, res):
        then(v.evaluate_javascript_finish(res).to_string())
    view.evaluate_javascript(code, -1, None, None, None, done)


def pointer_to(x, y):
    ev = Gdk.Event.new(Gdk.EventType.MOTION_NOTIFY)
    ev.motion.window = view.get_window()
    ev.motion.x, ev.motion.y = x, y
    ev.motion.time = Gtk.get_current_event_time()
    ev.set_device(Gdk.Display.get_default().get_default_seat().get_pointer())
    view.event(ev)


def next_width():
    if not pending:
        Gtk.main_quit()
        return False
    w = pending[0]
    win.set_size_request(w + int(args.chat) + 24, 800)
    win.resize(w + int(args.chat) + 24, 800)
    view.load_uri(f'http://localhost:{args.port}/visual/?view=call&shot&probe&stage={w}&chat={args.chat}')
    return False


def wait_report(tries=0):
    if view.get_title() and view.get_title().startswith('hit:'):
        js("document.getElementById('hit-report')?.textContent ?? ''", in_page)
    elif tries > 40:
        report('no probe result (is the harness running?)', fail=True)
        finish_width()
    else:
        GLib.timeout_add(100, wait_report, tries + 1)
    return False


def report(line, fail=False):
    global failed
    failed = failed or fail
    print(('  FAIL ' if fail else '  ') + line)


def in_page(text):
    print(f'--- stage {pending[0]}px')
    for line in text.splitlines():
        report('page: ' + line, fail='FAIL' in line)
    js(WATCH, lambda _: js(BUTTONS, pointer_pass))


def pointer_pass(listing):
    buttons = json.loads(listing)

    def step(i):
        if i >= len(buttons):
            finish_width()
            return False
        b = buttons[i]
        pointer_to(b['x'], b['y'])

        def check(over):
            report(f"pointer at {b['name']}'s centre is over: {over}", fail=over != b['name'])
            GLib.timeout_add(30, step, i + 1)
        GLib.timeout_add(120, lambda: js(OVER, check) and False)
        return False
    step(0)


def finish_width():
    pending.pop(0)
    GLib.idle_add(next_width)


def loaded(_v, ev):
    if ev == WebKit2.LoadEvent.FINISHED:
        GLib.timeout_add(300, wait_report)


view.connect('load-changed', loaded)
win.show_all()
GLib.idle_add(next_width)
GLib.timeout_add(30000 * len(widths), lambda: (print('timed out'), sys.exit(2)))
Gtk.main()
print('FAIL' if failed else 'PASS')
sys.exit(1 if failed else 0)
