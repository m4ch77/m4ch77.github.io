---
title: "ssp_000"
date: 2026-12-02
summary: "ssp_000 문제 풀이"
tags: ["Wargame"]
updated: 2026-12-02
# 이 파일은 Notion 에서 만들어졌습니다. 직접 고치면 다음 동기화에 덮입니다.
# 원본: https://app.notion.com/p/ssp_000-42a830f66e3d8017884ef882e1d10a7c
---
# Structure
![get_shell()](d542fe6980.png)
쉘을 실행하는 함수이다.
![main()](9e9917c3c4.png)
프로그램이 실행되면 0x40 크기의 버퍼를 선언하고, 해당 버퍼에 0x80 크기의 입력 값을 read() 함수로 받는다.
![checksec](e451afd094.png)
PIE를 제외한 보호 기법들이 걸려있다.
# Vuln
<empty-block/>
<empty-block/>
# Exploit
<empty-block/>
<empty-block/>
<empty-block/>
![](f203f8a640.png)
플래그를 얻을 수 있다.
# Notes
