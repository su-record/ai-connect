"""피클 커넥트 — 외부 데스크탑·LLM 앱 ↔ 피클 비동기 릴레이 브릿지.

피클은 바깥에서 들어오는 API를 열어 두지 않는다. 그래서 외부 앱과 피클은
중계 서버의 HTTP 인박스를 사이에 두고 폴링으로 메시지를 주고받는다.
이 백엔드는 그 인박스를 대신 호출하고, 마지막으로 받은 메시지를 SQLite 에 남긴다.

화면 흐름은 활성화가 먼저다.
  1) /api/activate — 연결을 확인하고 활성화한다.
       · 기본: 직접 만든 서버 — 서버 URL (+ 서버에 토큰을 걸었을 때만 토큰)
       · 월 구독: 호스팅 서버 — 고정 주소(vica.torylabs.dev) + 인증 토큰
  2) 활성화된 뒤에만 동기화·메시지 브릿지가 열린다.
  3) /api/disconnect — 설정을 지우고 처음(활성화) 화면으로 돌아간다.

연결의 기준은 서버 주소와 인증 토큰뿐이다. 룸 ID 같은 별도 값은 쓰지 않는다.

이 파일은 시작점이다. 실제 코드는 pickle_connect 패키지에 나눠 두었다(목록은 pickle_connect/__init__.py).
"""

import os
import sys

# 피클이나 flask run 이 어느 폴더에서 불러도 옆의 pickle_connect 패키지를 찾게 한다.
HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from flask import Flask  # noqa: E402

from pickle_connect import connect, messages, web  # noqa: E402

# 화면 파일(static/)을 이 폴더 기준으로 찾게 한다. 파일 경로로 직접 불러오면 플라스크가
# 이 폴더를 알아내지 못하고 현재 작업 폴더에서 static/ 을 찾는다.
app = Flask(__name__, root_path=HERE)
app.register_blueprint(connect.bp)
app.register_blueprint(messages.bp)
app.teardown_appcontext(web.close_db)
