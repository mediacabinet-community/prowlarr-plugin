import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseVideo, filesByEpisode } from '../src/files.ts'
import { heightIn, type Ids, matchMovie, matchSeries, nameOf } from '../src/match.ts'
import type { Item, Series } from '../src/protocol.ts'
import { episode, movie, series } from './items.ts'

/** What a name says it has, with a country if it names one; or why it's left out. */
const outcome = (name: string, of: Item | Series, ids?: Ids) => {
  if ('kind' in of) {
    const result = matchMovie(name, of, ids)
    return result.ok ? 'yes' : result.why
  }
  const result = matchSeries(name, of)
  return result.ok ? [nameOf(result.has), result.country].filter(Boolean).join(' ') : result.why
}

const table = (of: Item | Series, cases: [string, string][]) => {
  for (const [name, expected] of cases) {
    assert.equal(outcome(name, of), expected, name)
  }
}

const harbor = series('Night Harbor', { 0: 3, 1: 6, 2: 6, 3: 6 })

test('episodes', () => {
  table(harbor, [
    ['Night.Harbor.S02E04.1080p.WEB-DL.H264-GRP', 'S02E04'],
    ['Night Harbor S02 E04 720p HDTV', 'S02E04'],
    ['night_harbor_2x04_dvdrip', 'S02E04'],
    ['Night Harbor Season 2 Episode 4', 'S02E04'],
    ['Night.Harbor.2019.S02E04.720p.HDTV', 'S02E04'],
    ['Night Harbor (2019) - S02E04 - The Title [1080p]', 'S02E04'],
    ['[Group] Night Harbor - S02E04 [1080p]', 'S02E04'],
    ['[Group] Night Harbor S2 - 04 (1080p)', 'S02E04'],
    ['[Group] Night Harbor Season 2 - 04 (1080p)', 'S02E04'],
    ['www.example.org - Night.Harbor.S02E04.1080p', 'S02E04'],
    ['Night.Harbor.S02E04-720p.WEB', 'S02E04'],
    ['Night.Harbor.S02E04-10bit.WEB', 'S02E04'],
    ['Night.Harbor.S02E04v2.1080p', 'S02E04'],
    ['Night Harbor S02E04 24 Hours 1080p', 'S02E04'],
    ['Night Harbor - S02E04 - 24 Hours', 'S02E04'],
    ['Night.Harbor.US.S02E04.1080p', 'S02E04 US'],
    ['Night.Harbor.S00E03.1080p', 'S00E03'],
    ['Night.Harbor.S02E40.1080p.WEB-DL', 'episode'],
    ['Night.Harbor.Patrol.S02E04.1080p', 'title'],
    ['The.Night.Harbor.S02E04.1080p', 'title'],
    ['Night.S02E04.1080p', 'title'],
    ['Night Harbor - 17 [1080p]', 'unreadable'],
    // There's another series with this name.
    ['Night.Harbor.2004.S02E04.1080p', 'year'],
  ])
})

test('several episodes', () => {
  table(harbor, [
    ['Night.Harbor.S02E04E05.1080p.WEB-DL', 'S02E04–E05'],
    ['Night.Harbor.S02E04-E05.1080p.WEB-DL', 'S02E04–E05'],
    ['Night.Harbor.S02E04-05.1080p.WEB-DL', 'S02E04–E05'],
    ['Night.Harbor.S02E01-E06.1080p.WEB-DL', 'S02E01–E06'],
    ['Night Harbor S02E01 - S02E06 1080p', 'S02E01–E06'],
    ['Night.Harbor.2x01-2x06.DVDRip', 'S02E01–E06'],
    ['Night Harbor Season 2 Episodes 1-6', 'S02E01–E06'],
    // It doesn't have that many.
    ['Night.Harbor.S02E01-E08.1080p.WEB-DL', 'episode'],
  ])
})

test('seasons and whole series', () => {
  table(harbor, [
    ['Night.Harbor.S02.1080p.WEB-DL', 'Season 2'],
    ['Night.Harbor.S02.COMPLETE.1080p.WEB-DL', 'Season 2'],
    ['Night Harbor Season 2 Complete 1080p', 'Season 2'],
    ['Night Harbor - Season 02 [10bit]', 'Season 2'],
    ['Night Harbor (2019) Season 2 S02 1080p', 'Season 2'],
    ['Night Harbor Complete Season 2', 'Season 2'],
    ['Night Harbor Series 2 DVDRip', 'Season 2'],
    ['Night.Harbor.US.S02.1080p', 'Season 2 US'],
    ['Night.Harbor.S01-S03.1080p', 'Seasons 1–3'],
    ['Night.Harbor.S01-03.1080p', 'Seasons 1–3'],
    ['Night Harbor S01 - S03 1080p', 'Seasons 1–3'],
    ['Night.Harbor.S01S02S03.1080p', 'Seasons 1–3'],
    ['Night.Harbor.S01.S02.S03.1080p', 'Seasons 1–3'],
    ['Night.Harbor.S01+S03.1080p', 'Seasons 1, 3'],
    ['Night Harbor Seasons 1-3 2019 720p', 'Seasons 1–3'],
    ['Night Harbor Seasons 1 to 3', 'Seasons 1–3'],
    ['Night Harbor Season 1, 2 & 3', 'unreadable'],
    ['Night Harbor Seasons 1, 2 & 3', 'Seasons 1–3'],
    ['Night Harbor Season 1-3 Complete', 'Seasons 1–3'],
    ['Night Harbor Complete Series', 'Whole series'],
    ['Night Harbor The Complete Series 1080p', 'Whole series'],
    ['Night.Harbor.COMPLETE.1080p.BluRay', 'Whole series'],
    ['Night Harbor Specials', 'Specials'],
    ['Night.Harbor.S07.1080p', 'episode'],
    ['Night.Harbor.Patrol.S02.1080p', 'title'],
    ['Night Harbor Patrol Complete Series', 'title'],
    // Part of a season, without saying which.
    ['Night.Harbor.S02.Part.1.1080p', 'unreadable'],
    ['Night.Harbor.S02.Disc.1.BluRay', 'unreadable'],
    ['Night.Harbor.Complete.Second.Season', 'unreadable'],
  ])
})

test('titles written in other ways', () => {
  table(series('Marvel’s Agents of S.H.I.E.L.D.', { 1: 3 }), [
    ['Marvels.Agents.of.S.H.I.E.L.D.S01E01.1080p', 'S01E01'],
    ['Marvels.Agents.of.SHIELD.S01E01.1080p', 'S01E01'],
  ])
  table(series('Law & Order', { 3: 12 }), [['Law.and.Order.S03E12.720p', 'S03E12']])
  table(series('Pokémon', { 1: 2 }), [['Pokemon.S01E02.480p', 'S01E02']])
  table(series('9-1-1', { 1: 2 }), [
    ['9-1-1.S01E02.480p', 'S01E02'],
    ['9.1.1.S01.480p', 'Season 1'],
  ])
  table(series('24', { 1: 2 }), [
    ['24.S01E02.720p', 'S01E02'],
    ['24.S01.720p', 'Season 1'],
    ['24.Legacy.S01E02.720p', 'title'],
  ])
  table(series('雨の港', { 1: 2 }), [['雨の港 S01E02 1080p', 'S01E02']])
})

test('orders without seasons', () => {
  table(series('Sky Pirates', 120), [
    ['[Group] Sky Pirates - 105 [1080p][ABCD1234].mkv', '105'],
    ['[Group] Sky Pirates - 105v2 (1080p)', '105'],
    ['Sky Pirates Episode 105 720p', '105'],
    ['Sky.Pirates.S01E105.1080p', '105'],
    ['[Group] Sky Pirates - 101-112 [1080p]', '101–112'],
    ['[Group] Sky Pirates (001-120) [1080p]', '1–120'],
    ['[Group] Sky Pirates - 101 ~ 112 [1080p]', '101–112'],
    ['Sky Pirates Complete Series', 'Whole series'],
    // Which ones those are, this order doesn't say.
    ['Sky.Pirates.S02.1080p', 'unreadable'],
    ['Sky.Pirates.S02E05.1080p', 'episode'],
    ['[Group] Sky Pirates - 130 [1080p]', 'episode'],
  ])
})

test('movies', () => {
  table(movie('Sintel', 2010), [
    ['Sintel.2010.1080p.BluRay.x264-GRP', 'yes'],
    ['Sintel (2010) [1080p]', 'yes'],
    // Years differ by one between festivals and cinemas.
    ['Sintel.2011.1080p.WEB', 'yes'],
    ['Sintel.1998.1080p.WEB', 'year'],
    ['Sintel.1080p.WEB-DL', 'unreadable'],
    ['Sintel.Returns.2010.1080p', 'title'],
    ['The.Making.of.Sintel.2010', 'title'],
    ['Sintel.2010.S01E01.1080p', 'title'],
  ])
  table(movie('Blade Runner 2049', 2017), [
    ['Blade.Runner.2049.2017.2160p.UHD', 'yes'],
    ['Blade.Runner.1982.1080p', 'title'],
  ])
  table(movie('1917', 2019), [
    ['1917.2019.1080p.BluRay', 'yes'],
    ['1917.1080p.BluRay', 'unreadable'],
  ])
})

test('IDs decide for movies, when an indexer gives them', () => {
  const item = movie('The Tide', 2012, { external_ids: [['tmdb', '77'], ['imdb', 'tt0012345']] })
  assert.equal(outcome('La.Marea.2012.1080p', item, { imdb: 12345 }), 'yes')
  assert.equal(outcome('The.Tide.2012.1080p', item, { tmdb: 78 }), 'title')
  assert.equal(outcome('The.Tide.2012.1080p', item, { tmdb: 0, imdb: 0 }), 'yes')
})

test('heights', () => {
  assert.equal(heightIn('A.2160p.WEB'), 2160)
  assert.equal(heightIn('A.UHD.BluRay.1080p'), 1080)
  assert.equal(heightIn('A.4K.HDR'), 2160)
  assert.equal(heightIn('A.1080i.HDTV'), 1080)
  assert.equal(heightIn('A.DVDRip'), undefined)
})

test('the video in a download', () => {
  const file = (path: string, size: number) => ({ path, size })
  const film = movie('Sintel', 2010)
  assert.deepEqual(
    chooseVideo(
      [
        file('Sintel/Sample/sintel-sample.mkv', 900),
        file('Sintel/Extras/Making.Of.mkv', 800),
        file('Sintel/sintel.mkv', 700),
        file('Sintel/sintel.nfo', 1),
      ],
      film,
    ),
    { path: 'Sintel/sintel.mkv' },
  )
  // A title with such a word in it.
  assert.deepEqual(chooseVideo([file('The.Interview.2014.mkv', 9)], movie('The Interview', 2014)), {
    path: 'The.Interview.2014.mkv',
  })
  assert.match(
    (chooseVideo([file('a/a.rar', 9)], film) as { problem: string }).problem,
    /archive/,
  )
  assert.match((chooseVideo([file('a/a.exe', 9)], film) as { problem: string }).problem, /no video/)

  const wanted = episode('Night Harbor', 2, 4)
  assert.deepEqual(
    chooseVideo([file('x/n.s02e03.mkv', 9), file('x/n.s02e04.mkv', 5)], wanted),
    { path: 'x/n.s02e04.mkv' },
  )
  assert.deepEqual(chooseVideo([file('x/abc123.mkv', 9)], wanted), { path: 'x/abc123.mkv' })
  assert.ok('problem' in chooseVideo([file('x/n.s02e03.mkv', 9)], wanted))
  assert.ok('problem' in chooseVideo([file('x/a.mkv', 9), file('x/b.mkv', 9)], wanted))
})

test('the files of a pack', () => {
  const find = (paths: string[], wanted: number[], of: Series = harbor) => {
    const files = paths.map((path, i) => ({ path, size: 100 - i }))
    const found = filesByEpisode(files, of, wanted)
    return 'problem' in found
      ? found.problem
      : Object.fromEntries([...found.files].map(([id, f]) => [id, f.path]))
  }
  assert.deepEqual(
    find(
      [
        'NH/Season 1/Night.Harbor.S01E04.mkv',
        'NH/Season 2/Night.Harbor.S02E04.mkv',
        'NH/Season 2/Night.Harbor.S02E05.The.Interview.mkv',
        'NH/Season 2/Extras/Night.Harbor.S02E06.mkv',
        'NH/Season 2/Sample/night.harbor.s02e06.mkv',
      ],
      [204, 205, 206],
    ),
    {
      204: 'NH/Season 2/Night.Harbor.S02E04.mkv',
      205: 'NH/Season 2/Night.Harbor.S02E05.The.Interview.mkv',
    },
  )
  // The season is only in the folder's name.
  const folder = 'Night Harbor Season 2 1080p'
  assert.deepEqual(
    find([`${folder}/Night Harbor - 04.mkv`, `${folder}/05 - Fog.mkv`, `${folder}/E06.mkv`], [
      204, 205, 206,
    ]),
    {
      204: `${folder}/Night Harbor - 04.mkv`,
      205: `${folder}/05 - Fog.mkv`,
      206: `${folder}/E06.mkv`,
    },
  )
  assert.deepEqual(find(['NH/Specials/01 - Making it.mkv', 'NH/S00E99.mkv'], [1]), {
    1: 'NH/Specials/01 - Making it.mkv',
  })
  // One that's too many, but only if it's in a season that matters.
  const odd = ['NH/Night.Harbor.S01E07.mkv', 'NH/Night.Harbor.S02E01.mkv']
  assert.deepEqual(find(odd, [201]), { 201: odd[1] })
  assert.match(String(find(odd, [101, 201])), /it has S01E07/)
  assert.match(String(find(['NH/a.mkv', 'NH/b.mkv'], [201])), /don’t say which/)
  assert.match(String(find(['NH/a.rar'], [201])), /archive/)
  // The largest, when an episode is there twice.
  assert.deepEqual(find(['NH/S02E01.1080p.mkv', 'NH/S02E01.480p.mkv'], [201]), {
    201: 'NH/S02E01.1080p.mkv',
  })
  assert.deepEqual(find(['x/[G] Sky Pirates - 007 [1080p].mkv'], [7], series('Sky Pirates', 12)), {
    7: 'x/[G] Sky Pirates - 007 [1080p].mkv',
  })
})
