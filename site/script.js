// Download links point at the latest GitHub release. File names carry no
// version (see electron-builder.yml), so releases/latest/download/<name> always
// resolves; the API call only adds the version label and greys out anything a
// release doesn't include.
;(function () {
  var REPO = 'chrisbeaver/sqlite-editor'
  var BASE = 'https://github.com/' + REPO + '/releases/latest/download/'

  var links = document.querySelectorAll('[data-asset]')
  links.forEach(function (a) {
    a.href = BASE + a.getAttribute('data-asset')
  })

  // Best guess at the visitor's platform for the main button.
  var ua = navigator.userAgent
  var os = /Windows/.test(ua) ? 'win' : /Mac OS X|Macintosh/.test(ua) ? 'mac' : /Linux|X11/.test(ua) && !/Android/.test(ua) ? 'linux' : null
  var primary = document.getElementById('primary-download')
  var labels = { mac: 'Download for macOS', win: 'Download for Windows', linux: 'Download for Linux' }
  var card = os && document.querySelector('.platforms [data-os="' + os + '"]')
  if (card) {
    card.classList.add('current')
    var main = card.querySelector('.btn.primary')
    primary.textContent = labels[os]
    primary.href = main.href
    // Browsers don't reliably report Apple silicon vs Intel; the Apple-silicon
    // build is the default, and the hero's second button leads to the Intel one.
    if (os === 'mac') document.getElementById('other-platforms').textContent = 'Intel Mac & other platforms'
  }

  var meta = document.getElementById('release-meta')
  var versionLine = document.getElementById('download-version')
  fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
    .then(function (r) {
      if (r.status === 404) throw new Error('none')
      if (!r.ok) throw new Error('unavailable')
      return r.json()
    })
    .then(function (release) {
      var names = (release.assets || []).map(function (a) {
        return a.name
      })
      links.forEach(function (a) {
        if (names.indexOf(a.getAttribute('data-asset')) === -1) {
          a.setAttribute('aria-disabled', 'true')
          a.title = 'Not included in this release'
        }
      })
      var date = new Date(release.published_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
      meta.textContent = 'Version ' + release.tag_name.replace(/^v/, '') + ' · released ' + date + ' · free and open source'
      versionLine.innerHTML = ''
      versionLine.append(
        'Squealy Lite ' + release.tag_name.replace(/^v/, '') + ', built from source by GitHub Actions. ',
        Object.assign(document.createElement('a'), { href: release.html_url, textContent: 'Release notes' })
      )
    })
    .catch(function (e) {
      if (e.message !== 'none') return // rate-limited or offline: links still work
      meta.textContent = 'The first release is on its way.'
      links.forEach(function (a) {
        a.setAttribute('aria-disabled', 'true')
      })
      primary.href = '#download'
    })
})()
