import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import DevelopmentLogBody from './DevelopmentLogBody'

function render(markdown: string) {
  return renderToStaticMarkup(<DevelopmentLogBody markdown={markdown} />)
}

test('Notion HTML 표에서 강조, 인라인 코드, 링크, 범위 기호를 표시한다', () => {
  const html = render([
    '<table>',
    '<tr><th>**LCP**</th><th>설정</th></tr>',
    '<tr><td>**1.3초**</td><td>Next.js의 `revalidate`를 300초로 설정</td></tr>',
    '<tr><td>[홈](https://ddongmy.com)</td><td>93.17\\~93.27MB</td></tr>',
    '</table>',
    '## 다음 문단',
  ].join('\n'))

  assert.match(html, /<th><strong>LCP<\/strong><\/th>/)
  assert.ok(html.includes('<td><strong>1.3초</strong></td>'))
  assert.ok(html.includes('Next.js의 <code>revalidate</code>를 300초로 설정'))
  assert.ok(html.includes('<a href="https://ddongmy.com">홈</a>'))
  assert.ok(html.includes('<td>93.17~93.27MB</td>'))
  assert.ok(html.includes('<h2>다음 문단</h2>'))
})

test('기존 HTML과 GFM 표의 이스케이프, 코드 예시는 그대로 유지한다', () => {
  const html = render([
    '<table><tr><td><code>**원문**</code> **결과** <em>설명</em></td></tr></table>',
    '',
    '| 예시 |',
    '| --- |',
    '| \\*\\*원문\\*\\* |',
    '',
    '~~~txt',
    '<table><tr><td>**원문**</td></tr></table>',
    '**명령 ****`exec`**** 실행**',
    '~~~',
    '',
    '이미지 ![홈](/home.jpg)',
    '',
    '~~~mermaid',
    'graph TD',
    'A --> B',
    '~~~',
  ].join('\n'))

  assert.ok(html.includes('<code>**원문**</code> <strong>결과</strong> <em>설명</em>'))
  assert.ok(html.includes('<td>**원문**</td>'))
  assert.ok(html.includes('&lt;td&gt;**원문**&lt;/td&gt;'))
  assert.ok(html.includes('**명령 ****`exec`**** 실행**'))
  assert.ok(html.includes('<img src="/home.jpg" alt="홈"'))
  assert.ok(html.includes('class="mermaid-loading"'))
})

test('표에 삽입된 링크와 HTML에도 기존 허용 규칙을 적용한다', () => {
  const html = render('<table><tr><td>[위험](javascript:alert(1)) <b onclick="bad()">안내</b></td></tr></table>')
  assert.ok(html.includes('>위험</a>'))
  assert.doesNotMatch(html, /javascript:|onclick|bad\(/i)
})

test('연속된 강조 구간의 코드, 링크, 조사 앞의 인용문을 보존한다', () => {
  const html = render([
    '**실행 중인 ****`process.memoryUsage()`****를 호출했다.**',
    '',
    '- **`101`**** 연결 후 ****`1006`****으로 종료**된다.',
    '',
    'IWTC도 **트래픽 통계에 한해서 **[**홈**](https://ddongmy.com)**과 동일한 정책**이다.',
    '',
    '**“이 방법이 맞는가”**를 확인했다.',
  ].join('\n'))

  assert.ok(html.includes('<strong>실행 중인 <code>process.memoryUsage()</code>를 호출했다.</strong>'))
  assert.ok(html.includes('<strong><code>101</code> 연결 후 <code>1006</code>으로 종료</strong>된다.'))
  assert.ok(html.includes('<strong>트래픽 통계에 한해서</strong> <a href="https://ddongmy.com"><strong>홈</strong></a>'))
  assert.ok(html.includes('<strong>“이 방법이 맞는가”</strong>를'))
  assert.doesNotMatch(html, /\*\*/)
})

test('이미 정상인 링크와 코드의 강조 범위는 바꾸지 않는다', () => {
  const html = render([
    '더 보기 **[**홈**](https://ddongmy.com) 안내**입니다.',
    '',
    '**앞** ****`key`**** **뒤**',
    '',
    '``**실행 ****`명령`**** 끝**``',
    '',
    '---',
  ].join('\n'))

  assert.ok(html.includes('<strong><a href="https://ddongmy.com"><strong>홈</strong></a> 안내</strong>'))
  assert.ok(html.includes('<strong><code>key</code></strong>'))
  assert.ok(html.includes('<code>**실행 ****`명령`**** 끝**</code>'))
  assert.ok(html.includes('<hr/>'))
})
