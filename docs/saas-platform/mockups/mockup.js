// Переключатель состояний макета. У <body> атрибут data-state; элемент с
// data-show="a b" виден только в состояниях a и b: остальные скрипт прячет.
(function () {
  var style = document.createElement('style')
  document.head.appendChild(style)
  function apply(state) {
    document.body.dataset.state = state
    style.textContent = '[data-show]:not([data-show~="' + state + '"]){display:none !important}'
    document.querySelectorAll('.mock-bar button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.state === state))
    })
  }
  document.querySelectorAll('.mock-bar button').forEach(function (b) {
    b.addEventListener('click', function () { apply(b.dataset.state); history.replaceState(null, '', '#' + b.dataset.state) })
  })
  apply(location.hash.slice(1) || document.body.dataset.state)
  document.querySelectorAll('.seg').forEach(function (seg) {
    seg.addEventListener('click', function (e) {
      if (e.target.tagName !== 'BUTTON') return
      seg.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b === e.target)) })
    })
  })
})()
