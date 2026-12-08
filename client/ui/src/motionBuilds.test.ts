// Motion pass part 2 (#845): which surfaces use which motion. The motion itself is tested in lib/motion.test.ts
// (jsdom has no element.animate, so a mounted component never moves in a test).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (name: string) => readFileSync(resolve(__dirname, `components/${name}.svelte`), 'utf8')

describe('plan, poll and wheel popovers open out of their button and close back into it', () => {
  it.each(['WheelPopover', 'PollComposer', 'PlanComposer'])('%s', (name) => {
    const s = src(name)
    expect(s).not.toMatch(/class="[^"]*\bpop-in\b/)
    expect(s).toContain('use:popFrom={anchor}')
    expect(s).toContain('use:clickOutside={leave}')
    // every close goes through leave (closeBack): no direct onClose() call is left
    expect(s.match(/\bonClose\(\)/g) ?? []).toEqual([])
    expect(s).toMatch(/closeBack\(root, anchor, onClose\)/)
  })
})

describe('build page Actions menu', () => {
  it('the menu and the delete prompt grow out of the Actions button and shrink back into it', () => {
    const s = src('BuildActions')
    expect(s).not.toMatch(/class="[^"]*\bpop-in\b/)
    expect(s.match(/in:popOut=\{\{ from: opener \}\} out:popOut=\{\{ from: opener \}\}/g)?.length).toBe(2)
  })
})

describe('builds and clips filter panel', () => {
  it('slides in from the right, making its room as it comes', () => {
    expect(src('GameFilterPanel')).toMatch(/in:slideEdge=\{\{ side: 'right', space: true \}\} out:slideEdge=\{\{ side: 'right', space: true \}\}/)
  })
})

describe('builds list', () => {
  it('the selection bar drops in over the header', () => {
    expect(src('BuildsSelectBar')).toMatch(/class="select-bar"[^>]*in:dropIn out:dropIn/)
  })

  it.each(['BuildCard', 'BuildRow'])('%s: the star bounces as it turns on', (name) => {
    expect(src(name)).toContain("use:bumpWhen={{ on: fav, key: `fav:${message.id}` }}")
  })

  it('cards move between Favourites and the rest, and shrink away when archived or deleted, only when you did it', () => {
    const s = src('BuildsChannel')
    // the outro is local: a global one would hold the browse view (or the old channel) on screen as it goes (review)
    expect(s.match(/in:receive\|global=\{\{ key: m\.id \}\} out:send=\{\{ key: m\.id \}\} animate:closeGap/g)?.length).toBe(2)
    expect(s).not.toContain('out:send|global')
    expect(s).toContain('onlyMarkedMoved(')
    expect(s).not.toContain('anyMotion')
    expect(s).toContain('markMotion([`fav:${m.id}`])')
    expect(s).toMatch(/markMotion\(\[`gone:\$\{m\.id\}`\]\)/)
    expect(s).toMatch(/markMotion\(ids\.map\(\(id\) => `\$\{a\.key === 'favourite' \|\| a\.key === 'unfavourite' \? 'fav' : 'gone'\}:\$\{id\}`\)\)/)
  })
})

describe('popovers opened from a button grow out of it and shrink back (#845 hunt)', () => {
  it.each([
    ['EmojiGifPopover', 'anchor'],
    ['EmojiPopover', 'anchor'],
    ['SoundboardPopover', 'anchor'],
    ['ForwardPicker', 'anchor'],
    ['InboxPopover', 'from'],
    ['PinsPopover', 'from'],
  ])('%s', (name, from) => {
    const s = src(name)
    expect(s).not.toMatch(/class="[^"]*\bpop-in\b/)
    expect(s).toContain(`in:popOut={{ from: ${from} }} out:popOut={{ from: ${from} }}`)
  })

  it('the inbox and pins buttons are handed over as where they grow from', () => {
    expect(readFileSync(resolve(__dirname, 'routes/Shell.svelte'), 'utf8')).toContain('<InboxPopover from={inboxButton}')
    expect(src('TextChannel')).toContain('from={pinsBtn}')
    expect(src('ClipsHeader')).toContain('from={pinsBtn}')
  })
})

describe('the composer makes room as things join it (#845 hunt)', () => {
  it('the reply bar opens its height above the input, and closes it', () => {
    expect(src('Composer')).toContain('<div class="replying" in:rise out:rise>')
  })

  it('attachments: the strip opens its height, and each chip opens its space', () => {
    const s = src('ComposerFiles')
    expect(s).toContain('<div class="files" in:rise out:rise>')
    expect(s).toMatch(/<li class="chip"[^>]*in:chipIn out:chipIn>/)
  })
})

describe('portalled pickers grow out of what opened them and close through a stand-in (#845 overnight)', () => {
  it.each([
    ['StatusPicker', 'opener'],
    ['PeoplePopover', 'opener'],
    ['SendLaterMenu', 'anchor'],
    ['ComposerPlusMenu', 'anchor'],
    ['ScheduledPopover', 'anchor'],
    ['WhenPicker', 'anchor'],
    ['DatePicker', 'anchor'],
    ['Select', 'trigger'],
  ])('%s', (name, from) => {
    const s = src(name)
    expect(s).not.toMatch(/class="[^"]*\bpop-in\b/)
    expect(s).toContain(`use:popFrom={${from}}`)
    expect(s).toMatch(new RegExp(`closeBack\\((el|list), ${from}, `))
    // no close path skips it (SendLaterMenu hands its own onClose on to the WhenPicker it becomes)
    expect((s.match(/\bonClose\(\)/g) ?? []).length).toBe(0)
  })
})
