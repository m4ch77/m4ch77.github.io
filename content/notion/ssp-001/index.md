---
title: "ssp_001"
date: 2026-12-02
summary: "ssp_001 문제 풀이"
tags: ["Wargame"]
updated: 2026-12-02
# 이 파일은 Notion 에서 만들어졌습니다. 직접 고치면 다음 동기화에 덮입니다.
# 원본: https://app.notion.com/p/ssp_001-429830f66e3d801cad58fbf42fcfdf50
---
# Structure
![get_shell()](4299a43209.png)
![print_box()](79490dbfa4.png)
![menu()](8106a52bfe.png)
![main()](dcb9b0422a.png)
프로그램을 실행하면 menu() 함수를 출력하고, F를 입력하면 box 변수에 문자열을 입력받는다.<br>P를 입력하면 정수를 입력받고 print_box() 함수를 출력하는데, 해당 함수는 box 변수에서 인덱스 접근으로 해당하는 바이트를 16진수로 출력한다.<br>E를 입력하면 작성할 name 길이를 입력받고, 해당 길이만큼 read로 문자열을 읽어 name 변수에 저장한다.
![checksec](967f20b4df.png)
PIE를 제외한 보호 기법들이 걸려있다.
# Vuln
위 프로그램은 
# Exploit
![](42b4b869e1.png)
# Notes
