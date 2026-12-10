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

describe('notices, the call band and the ring come in from where they live (#845 overnight)', () => {
  it('the app notice slides down from the top, past its margin, and back up', () => {
    const s = readFileSync(resolve(__dirname, 'routes/Shell.svelte'), 'utf8')
    expect(s).toMatch(/<div class="toast notice" role="status" in:slideEdge=\{\{ side: 'top', past: 112 \}\} out:slideEdge=\{\{ side: 'top', past: 112 \}\}>/)
  })

  it("the clips notice slides up from the channel's bottom", () => {
    expect(src('ClipsChannel')).toMatch(/<p class="toast notice" role="status" in:slideEdge=\{\{ side: 'bottom', past: 72 \}\} out:slideEdge=\{\{ side: 'bottom', past: 72 \}\}>/)
  })

  it('the call band opens its height under the header, and people join its roster as chips', () => {
    const s = src('CallBand')
    expect(s).toMatch(/<div class="band"[^>]*in:rise out:rise/)
    expect(s).toMatch(/<button type="button" class="who"[^>]*in:chipIn out:chipIn/)
  })

  it('an incoming ring drops in and goes back up', () => {
    const s = src('CallRingPopover')
    expect(s).not.toMatch(/class="ring pop-in"/)
    expect(s).toMatch(/<div class="ring" in:dropIn out:dropIn/)
  })
})

describe('the replies panel slides in from the right once, not again on each thread (#845 overnight)', () => {
  it.each(['TextChannel', 'ClipsChannel'])('%s', (name) => {
    const s = src(name)
    // the slide sits between the {#if} (opening) and the {#key} (switching threads), so only opening plays it
    expect(s).toMatch(/\{#if repliesRoot\}\s*<div class="replies-slot" in:slideEdge=\{\{ side: 'right' \}\} out:slideEdge=\{\{ side: 'right' \}\}>\s*\{#key repliesRoot\.id\}/)
    expect(s).toMatch(/\.replies-slot \{ position: absolute; top: 0; right: 0; bottom: 0; width: var\(--replies-w\); z-index: 3; \}/)
  })
})

describe('the quotes leaderboard slides in from the right (#845 overnight)', () => {
  it('in and out', () => {
    expect(src('Leaderboard')).toMatch(/<div class="leaderboard" in:slideEdge=\{\{ side: 'right' \}\} out:slideEdge=\{\{ side: 'right' \}\}/)
  })
})

describe('lists where you remove things: it shrinks away and the rest close the gap (#845 overnight)', () => {
  it.each([
    ['PinsPopover', 'm.id', 'messageId'],
    ['InboxPopover', 'r.id', 'r.id'],
    ['ScheduledList', 's.id', 'id'],
    ['SavedList', 'b.id', 'id'],
  ])('%s', (name, key, marked) => {
    const s = src(name)
    expect(s).toContain(`out:removed={{ key: ${key} }} animate:gap`)
    expect(s).toContain('const { see, out: removed, gap } = removals()')
    expect(s).toMatch(/\$effect\.pre\(\(\) => see\(/)
    expect(s).toContain(`markMotion([\`gone:\${${marked}}\`])`)
  })
})

describe('mention counts pop in and bump as they go up; toggles bounce on (#845 overnight)', () => {
  const shell = () => readFileSync(resolve(__dirname, 'routes/Shell.svelte'), 'utf8')
  it.each([
    ['Shell home', () => shell(), 'home'],
    ['Shell server tab', () => shell(), 'badge.mentions'],
    ['Shell inbox', () => shell(), 'inboxBadge()'],
    ['ChannelList channel', () => src('ChannelList'), 'read.mentions'],
    ['ChannelList voice chat', () => src('ChannelList'), 'badge.mentions'],
    ['ConversationList DM', () => src('ConversationList'), 'badge'],
    ['QuoteItem trophy', () => src('QuoteItem'), 'line.awards'],
  ])('%s', (_name, file, n) => {
    // (no outro where an unread dot takes the pill's place: they'd show together, review)
    expect(file()).toMatch(new RegExp(`in:pillIn (out:pillIn )?use:bumpOnRise=\\{${n.replace(/[()]/g, '\\$&')}\\}`))
  })

  it('the GIF star and the quote award bounce as they turn on', () => {
    expect(src('GifPicker')).toContain("use:bumpWhen={{ on: starred, key: '' }}")
    expect(src('QuoteItem')).toContain("use:bumpWhen={{ on: line.awarded, key: '' }}")
  })
})

describe('a right column that appears because its view changed slides like a toggled one (#846)', () => {
  it('the right panel counts as hidden while it has nothing to show (search opening on Home or in a DM slides in)', () => {
    expect(readFileSync(resolve(__dirname, 'routes/Shell.svelte'), 'utf8')).toContain("use:reveal={{ side: 'right', hidden: hideRight || !rightKind, space: !videoOnScreen }}")
  })
})

describe('the reaction row opens and closes its height (#846)', () => {
  it('the first reaction opens the row, and removing the last closes it instead of snapping', () => {
    expect(src('ReactionRow')).toContain('<div class="reactions" in:rise out:rise>')
  })
})

describe('back from full view, the stream shrinks into its grid tile (#846)', () => {
  it('full view notes its stage as it goes; the tile that mounts for that stream grows from it once placed', () => {
    // measured while on screen: the stage is out of the page by the time the cleanup runs (review)
    expect(src('FullView')).toContain('noteBox(`back:${key}`, el.isConnected ? box() : last)')
    expect(src('StreamTile')).toMatch(/settleThenGrow\(el, takeSource\(`back:\$\{channelId\}:\$\{streamer\}`\)\)/)
  })
})

describe('smaller surfaces (#845 overnight)', () => {
  it('the server header menu grows out of its toggle', () => {
    const s = readFileSync(resolve(__dirname, 'routes/Shell.svelte'), 'utf8')
    expect(s).toContain('<div class="menu head-menu menu-surface" in:popOut={{ from: serverToggle }} out:popOut={{ from: serverToggle }} role="menu"')
  })

  it('the live preview grows out of its LIVE badge and closes back into it', () => {
    const s = src('LivePopover')
    expect(s).not.toMatch(/class="[^"]*\bpop-in\b/)
    expect(s).toContain('use:popFrom={anchor}')
    expect(s).toContain('const leave = () => closeBack(pop, anchor, onClose)')
    expect((s.match(/\bonClose\(\)/g) ?? []).length).toBe(0)
  })

  it('the Quote of the Year banner opens its height when the event starts and closes when it ends', () => {
    expect(src('QotyBanner')).toContain('<div class="qoty-banner" in:rise out:rise role="region"')
  })
})

describe('settings lists: what you delete shrinks away (#845 overnight)', () => {
  it.each([
    ['EmojiSettings', 'e.id', 'id'],
    ['SoundboardSettings', 's.id', 's.id'],
    ['BlockedPeople', 'p.id', 'id'],
  ])('%s', (name, key, marked) => {
    const s = src(name)
    expect(s).toContain(`out:removed={{ key: ${key} }} animate:gap`)
    expect(s).toMatch(/\$effect\.pre\(\(\) => see\(/)
    expect(s).toContain(`markMotion([\`gone:\${${marked}}\`])`)
  })

  it('WheelSettings shrinks a deleted wheel (no gap slide: its edit row shares the item)', () => {
    const s = src('WheelSettings')
    expect(s).toContain('out:removed={{ key: w.id }}')
    expect(s).toContain('markMotion([`gone:${w.id}`])')
  })

  it('the people picker: a picked person joins and leaves as a chip', () => {
    expect(src('PeoplePicker')).toContain('<button class="chip" in:chipIn out:chipIn aria-label="Remove {nameOf(id)}"')
  })
})

describe('round two (#845 overnight)', () => {
  it('the delete confirm and the clip menus grow out of their button', () => {
    expect(src('DeleteButton')).toContain('class="ask menu-surface" in:popOut={{ from: opener }} out:popOut={{ from: opener }}')
    expect(src('ClipActions').match(/in:popOut=\{\{ from: opener \}\} out:popOut=\{\{ from: opener \}\}/g)?.length).toBe(2)
  })

  it('a clip you delete shrinks out of the feed (list and wall)', () => {
    expect(src('ClipActions')).toContain('markMotion([`gone:${message.id}`])')
    expect(src('ClipFeed').match(/<div class="cell" out:removed=\{\{ key: m\.id \}\} animate:gap>/g)?.length).toBe(2)
  })

  it.each([
    ['profileEditor/ProfileEditor', '<div class="confirm" in:rise out:rise role="alert">'],
    ['profileEditor/ProfileEditor', '<span class="ok" in:pillIn role="status">Saved</span>'],
    ['ChangePassword', '<form in:rise out:rise onsubmit={submit}>'],
    ['ClipReplies', 'class="replies" in:rise out:rise'],
    ['ClipReplies', 'class="unsent-reply" in:rise out:rise'],
    ['profileEditor/LooksTiles', '<div class="nudge" in:rise out:rise role="note">'],
    ['GameActivitySettings', '<form class="add-form" in:rise out:rise onsubmit={save}>'],
    ['QotyVoting', '<div class="add" in:rise out:rise>'],
    ['QuoteComposer', '<div class="warn" in:rise out:rise role="alertdialog"'],
    ['BuildForm', '<p class="guess" in:rise out:rise>'],
  ])('%s opens in place: %s', (name, needle) => {
    expect(src(name)).toContain(needle)
  })
})

describe('more settings lists: what you restore, unban or remove shrinks away (#845 overnight)', () => {
  it.each([
    ['RecentlyDeleted', 'd.channel.id'],
    ['DeletedServers', 'd.server.id'],
    ['ServerBans', 'b.id'],
    ['NotificationSettings', 'p.id'],
    ['PrivacySettings', 'p.id'],
  ])('%s', (name, key) => {
    const s = src(name)
    expect(s).toContain(`out:removed={{ key: ${key} }} animate:gap`)
    expect(s).toMatch(/\$effect\.pre\(\(\) => see\(/)
    expect(s).toMatch(/markMotion\(\[`gone:\$\{[^}]+\}`\]\)/)
  })
})

describe('titlebar chips open their space in the row (#845 overnight)', () => {
  it('the connection chip, the two notices and Restart to update', () => {
    const s = readFileSync(resolve(__dirname, 'routes/Shell.svelte'), 'utf8')
    expect(s).toContain('<span class="conn" in:chipIn out:chipIn role="status"><ConnText /></span>')
    expect(s.match(/<span class="conn auto-report" in:chipIn out:chipIn role="status">/g)?.length).toBe(2)
    expect(s).toContain('<button class="win update" in:chipIn out:chipIn')
  })
})

describe('inline errors open their height instead of snapping in (#845 overnight)', () => {
  it('every one-line `{#if …}<p class="error-text">` rises in and out', async () => {
    const { readdirSync, statSync } = await import('node:fs')
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = resolve(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.svelte') ? [p] : [] })
    const offenders: string[] = []
    for (const f of [...walk(resolve(__dirname, 'components')), ...walk(resolve(__dirname, 'routes'))]) {
      for (const m of readFileSync(f, 'utf8').matchAll(/\{#if [^}]*\}<p class="error-text"([^>]*)>/g)) if (!m[1].includes('in:rise')) offenders.push(`${f}: ${m[0]}`)
    }
    expect(offenders).toEqual([])
  })
})

describe('round three (#845 overnight)', () => {
  it('quote lines: a new one opens its height, one you remove shrinks away', () => {
    const s = src('QuoteComposer')
    expect(s).toContain('in:rise out:removed={{ key: String(r.key) }}')
    expect(s).toContain('markMotion([`gone:${key}`])')
  })

  it('build screenshots pop in and out', () => {
    expect(src('BuildForm')).toContain('<li draggable="true" in:pillIn out:pillIn')
  })

  it.each([
    ['HiddenGameList', 'p.id'],
    ['GameActivitySettings', 'g.exe'],
    ['ClipDropSettings', 'f'],
  ])('%s: what you remove shrinks away', (name, key) => {
    const s = src(name)
    expect(s).toContain(`out:removed={{ key: ${key} }} animate:gap`)
    expect(s).toMatch(/\$effect\.pre\(\(\) => see\(/)
    expect(s).toContain('markMotion([`gone:${' + key + '}`])')
  })

  it('a clip being sent opens its row in the list', () => {
    expect(src('ClipFeed')).toContain('<div class="pending-row" in:rise>')
  })
})

describe('cards and voice settings (#845 overnight)', () => {
  it('a plan answer row opens when its first person answers', () => {
    expect(src('PlanCard')).toContain('{#if who.length}<li in:rise out:rise>')
  })
  it('a poll tally pops in when results show', () => {
    expect(src('PollCard')).toContain('<span class="tally" in:chipIn>')
  })
  it('the noise suppression notes open their height', () => {
    expect(src('VoiceSettings').match(/in:rise out:rise/g)?.length).toBeGreaterThanOrEqual(3)
  })
})

describe('categories open and close row by row (#849)', () => {
  it('ChannelList: a heading or Archived toggle marks just its rows; the rows rise, gated, and stay direct children for dragging', () => {
    const s = src('ChannelList')
    expect(s).toContain('onclick={() => fold(sec.channels.map((c) => c.id), () => toggleSection(sec.key))}')
    expect(s).toContain('onclick={() => fold(layout.archived.map((c) => c.id), () => (archivedOpen = { ...archivedOpen, [serverId]: !open }))}')
    expect(s.match(/in:rise\|global=\{\{ on: moving\(c\) \}\} out:rise\|global=\{\{ on: moving\(c\) \}\}/g)?.length).toBe(3)
    expect(s).toContain("markMotion(ids.map((id) => `fold:${id}`), 600)")
    expect(s).not.toContain('row-slot')
  })
})

describe('DM categories open and close row by row (#849)', () => {
  it('one keyed list either way, so the row you are in is not drawn again; rows rise, gated by the toggle', () => {
    const s = src('ConversationList')
    expect(s).toContain('{#each sec.items as c (c.channel.id)}{#if !cat.collapsed || c.channel.id === activeId}{@render row(c)}{/if}{/each}')
    expect(s).not.toContain('sec.items.filter((c) => c.channel.id === activeId)')
    expect(s).toContain('<button class="row" in:rise|global={{ on: folding(c.channel.id) }} out:rise|global={{ on: folding(c.channel.id) }}')
    expect(s).toContain('onclick={() => fold(sec)}')
  })
})

describe('channels you make, delete, archive or unarchive open or close their row (#850)', () => {
  it('marked where each happens; the list checks the marks', () => {
    expect(src('ChannelList')).toContain('markMotion([`new:${serverId}:${name}`])')
    expect(src('ChannelList')).toContain('hasMotion(`new:${c.server_id}:${c.name}`)')
    expect(src('DeleteChannelDialog')).toContain('markMotion([`fold:${channel.id}`])')
    expect(src('ChannelMenu')).toContain('markMotion([`fold:${channel.id}`]), api.setChannelArchived')
  })
})

describe('lists you change yourself glide (#851)', () => {
  it('wheel options are keyed by the option, open, close and glide', () => {
    const s = src('WheelEditor')
    // by option and which repeat of it (a saved wheel can repeat one: duplicate keys throw, review)
    expect(s).toContain("{#each options as o, i (o + '\\u0000' + nth(i))}")
    expect(s).toContain('<li in:rise out:rise animate:glide>')
  })
  it('showcase picks pop in and out and glide as they move', () => {
    expect(src('TrophyCase')).toContain('<li data-key={key} in:pillIn out:pillIn animate:glide>')
  })
  it('a quote added to the vote opens its row', () => {
    expect(src('QotyVoting')).toContain('<div class="opt" in:rise')
  })
})

describe('small leftovers (#852)', () => {
  it('poll bars grow to their share; Load more rises; patch notes unfold', () => {
    expect(src('PollCard')).toContain('in:fillIn={{ to: percent(t.votes, poll.voters) / 100 }}')
    expect(src('FullProfile')).toContain('<li in:rise>')
    expect(src('PatchNotes')).toContain('<details class="previous" use:unfold>')
  })
})

describe('day two, batch one (#845)', () => {
  it.each([
    ['MenuFlyout', 'class="flyout menu-surface" in:popOut={{ from: itemEl }}'],
    ['Loading', '<p class="loading fade-in" role="status">'],
    ['VoiceStatus', '<div class="vc-card" in:rise out:rise>'],
    ['TextChannel', '<button class="jump" in:pillIn out:pillIn'],
    ['TextChannel', '<div class="drop-zone fade-in" aria-hidden="true" out:exitFade>'],
    ['TextChannel', '<div class="sched-line" in:rise out:rise>'],
    ['Composer', '<div class="folder" in:rise out:rise role="status">'],
    ['Composer', '<div class="temp" in:rise out:rise'],
    ['MessageItem', '<div class="embed-slot" in:rise><LinkEmbed'],
    ['MessageItem', '<div class="embed-slot" in:rise><ServerInviteCard'],
    ['VoicePanel', '<div class="slot" out:shrinkAway'],
    ['UpdateFailed', "in:slideEdge={{ side: 'bottom', past: 24 }} out:slideEdge={{ side: 'bottom', past: 24 }}"],
    ['UpdateFailed', 'translate: -50% 0;'],
    ['UserTile', '{:else if entry.muted}<span class="badge" in:pillIn>'],
    ['CallBand', '{:else if p.muted}<span class="flag" in:pillIn>'],
  ])('%s: %s', (name, needle) => {
    expect(src(name)).toContain(needle)
  })
  it('every voice notice opens its height', () => {
    expect(src('VoiceStatus').match(/<p class="vc-[^"]*" in:rise out:rise role="status">/g)?.length).toBe(7)
  })
  it('the message hover bar still only fades in (#173: sweeping down a channel must not leave half-faded bars, review)', () => {
    expect(src('MessageItem')).not.toContain('  .actions { transition: opacity var(--dur) var(--ease); }')
    expect(src('MessageItem')).toContain('.embed-slot { display: flow-root; }')
  })
})

describe('day two, batch two (#845)', () => {
  it('switching what a pane shows settles in from a little faded (CSS, no markup), off when streaming or unfocused', () => {
    const css = readFileSync(resolve(__dirname, 'app.css'), 'utf8')
    expect(css).toContain('@keyframes view-in { from { opacity: .35; } }')
    expect(css).toContain(':where(main.panel.content, .right-view, .modal .content) > :where(*:not(.modal-close)), :where(.panel.side) > :where(.list) { animation: view-in var(--dur-fast) var(--ease); }')
    // not one that finished: focus coming back mustn't replay it (review)
    expect(css).toContain(':where(.streaming, .unfocused) :where(main.panel.content, .right-view, .modal .content, .panel.side) > :where(*:not(.entered)) { animation: none; }')
    expect(css).toContain('@media (prefers-reduced-motion: reduce) { :where(main.panel.content, .right-view, .modal .content, .panel.side) > :where(*) { animation: none; } }')
    expect(css).toContain('.leaving, .leaving * { animation: none !important; }')
    expect(readFileSync(resolve(__dirname, 'lib/entrances.ts'), 'utf8')).toContain("'view-in'")
  })
  it('a message you delete closes its height', () => {
    expect(src('TextChannel')).toContain('out:rise|global={{ on: hasMotion(`gone:${m.id}`) }}')
    expect(src('TextChannel')).toContain('onDelete={() => (markMotion([`gone:${m.id}`]), api.deleteMessage(m.id))}')
    expect(src('ThreadChat')).toContain('out:rise={{ on: hasMotion(`gone:${m.id}`) }}')
  })
  it.each([
    ['BuildPeek', 'out:popAway={{ on: !docked }}'], ['EditHistoryDialog', 'out:popAway'], ['LinkStatsPanel', 'out:popAway'],
    ['StageShareBox', 'out:popAway'], ['WheelLine', 'out:popAway'], ['profileEditor/EditorPopover', 'out:popAway'],
    ['VoiceSettings', 'class="warn" in:rise out:rise data-mic-clipping'], ['GameActivitySettings', '<p class="seen" in:rise out:rise'],
    ['KeybindSettings', '{#if recording}<small in:rise out:rise>'], ['FullView', '<div class="overlay fade-in" out:exitFade'],
    ['StreamTile', '<div class="overlay fade-in" out:exitFade'], ['CrashReportPrompt', '<span class="prompt" in:chipIn'],
  ])('%s: %s', (name, needle) => {
    expect(src(name)).toContain(needle)
  })
  it('the soundboard menu and its delete prompt ease away', () => {
    expect(src('Soundboard').match(/out:popAway/g)?.length).toBe(2)
  })
})

describe('day two, batch three (#845)', () => {
  it('segmented rows and the right panel tabs slide their pick', () => {
    expect(src('Segmented')).toContain('if (el && on && lastOn !== on) slidePick(el, lastOn, on)')
    expect(src('RightViewTabs')).toContain('slidePick(list, lastOn, on)')
  })
  it('avatars and message pictures fade in once decoded', () => {
    expect(src('Avatar')).toContain('{@attach fadeOnLoad}')
    expect(src('MessageFiles').match(/\{@attach fadeOnLoad\}/g)?.length).toBe(2)
  })
})

describe('day two, batch four (#845)', () => {
  it('search results settle in; servers you join or leave open or close their place in the rail', () => {
    expect(src('SearchResults')).toContain('<button type="button" class="result fade-in"')
    expect(readFileSync(resolve(__dirname, 'routes/Shell.svelte'), 'utf8')).toContain('<button class="tab" in:rise out:rise data-server={s.id}')
  })
})

describe('the last of the motion (#853, #854, #855)', () => {
  it('opening or closing the edit box eases the message body\'s height', () => {
    expect(src('MessageItem')).toContain('tweenHeightOn(() => bodyEl, () => editing)')
    expect(src('MessageItem')).toContain('<div class="body" bind:this={bodyEl}>')
  })
  it('conversations and people glide to their new places, not while dragging, not across servers', () => {
    expect(src('ConversationList')).toContain("glideOn(() => listEl, () => order, '.row', 'data-conv', { off: () => lifted })")
    expect(src('MemberList')).toContain("glideOn(() => listEl, () => order, '.row', 'data-member', { scope: () => serverId })")
    expect(src('MemberList')).toContain('data-member={m.user.id}')
    expect(src('PeopleBoard')).toContain("glideOn(() => boardEl, () => order, '.card', 'data-person')")
  })
  it('another server\'s channels settle in; the app and sign-in settle in once, with nothing left on the tree', () => {
    expect(src('ChannelList')).toContain('fadeOn(() => listEl, () => serverId)')
    const shell = readFileSync(resolve(__dirname, 'routes/Shell.svelte'), 'utf8')
    const login = readFileSync(resolve(__dirname, 'routes/Login.svelte'), 'utf8')
    expect(shell).toContain('<div class="app" {@attach settleIn}>')
    expect(login).toContain('<main data-tauri-drag-region {@attach settleIn}>')
    expect(shell).not.toMatch(/<div class="app"[^>]*fade-in/)
  })
})
