---
title: "basic_rop_x86"
date: 2026-12-07
summary: "basic_rop_x86 문제 풀이"
tags: ["Wargame"]
updated: 2026-12-07
# 이 파일은 Notion 에서 만들어졌습니다. 직접 고치면 다음 동기화에 덮입니다.
# 원본: https://app.notion.com/p/basic_rop_x86-42f830f66e3d80729dcbf46c356f819d
---
# Structure
# Vuln
# Exploit
<empty-block/>
# Notes
x64와 다르게 x86은 인자를 스택에 push하여 call을 호출하기 때문에 return 주소가 인자 위에 존재한다.
ROP 체이닝 시에는 main 함수 제외 다른 함수 진입 전에 pop 가젯등을 찾아 인자 개수만큼 없애주고 호출해야 한다. (main esp를 return 주소나 인자로 해석하지 않고 프레임을 깔기에 괜찮고, 타 함수들은 인자 정리를 하지 않고 호출시에 esp가 인자를 가리키기에 esp를 return, esp+4를 인자로 해석하기 때문)
