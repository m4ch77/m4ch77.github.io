---
title: "x86/x64 함수 호출 규약 (System V ABI)"
date: 2026-11-30
summary: "함수 호출 규약 정리"
tags: ["Knowledge"]
updated: 2026-11-30
# 이 파일은 Notion 에서 만들어졌습니다. 직접 고치면 다음 동기화에 덮입니다.
# 원본: https://app.notion.com/p/x86-x64-System-V-ABI-428830f66e3d80ea9730f238b3c1fa63
---
# What is Calling Convention?
함수의 호출 및 반환에 대한 약속으로, 이번 글에서는 x86(cdecl), x64(System V ABI) 규약을 다룬다.
간단히 caller 호출 세팅, call func, callee 함수 프롤로그, callee 함수 에필로그로 구성된다.
```c
# include <stdio.h>
int test(char a, char b, char c, char d) {
    char buf[16];
    return a + b + c + d;
}
int main() {
    test('A', 'B', 'C', 'D');
    return 0;
} 
```
위 코드를 컴파일 했을때, 각각 어떻게 작동하는지 알아보자.
# x86(cdecl)
## caller 호출 세팅
32bit 에서는 함수의 인자를 스택에 저장하여 함수를 호출한다.
![logic](80d0304b3d.png)
![in gdb](4f431a39a6.png)
오른쪽→왼쪽 인자 순서로 push하여 esp가 첫 번째 인자를 가리키도록 한다.
## call func
![logic](643909a032.png)
![in gdb](d25682d0bb.png)
함수 호출시, 함수가 끝나고 실행할 다음 코드의 주소를 push하여 저장한다. (해당 행동까지 caller의 영역이다.)
![](33f900f62d.png)
스택에서 esp 값에 0x8048455 값이 push 된 것을 알 수 있는데, 이 주소를 조회하면 test() 함수를 호출한 다음 코드의 주소인 것을 알 수 있다.
## callee 함수 프롤로그
![logic](dde844dba1.png)
![in gdb](e11519024b.png)
함수가 호출되면, 현재 ebp 값은 caller의 ebp 값으로, sfp에 저장하기 위해 `push ebp`, push시에 esp 값이 callee의 ebp 위치이기 때문에 `mov ebp, esp`로 ebp에 callee ebp를 저장한다.
`push ebx`는 callee-saved 레지스터로, callee가 맘대로 값을 바꿀 수 없는 레지스터이기에 사용하기 전에 스택에 값을 저장하는 과정이다.
이후, 선언한 지역변수 및 인자를 저장하기 위해 버퍼 크기 0x10, 인자 합 크기 0x10을 합쳐 `sub esp, 0x20`으로 공간을 생성한다.
![in gdb](5fe1349e37.png)
![](17993fa868.png)
push한 인수들을 ebp를 기준으로 계산하여 레지스터에 담은 후, 해당 값들을 \[ebp-X\]로 계산하여 생성한 공간에 저장한다. (ebp+8부터 시작하는 이유는 ebp 밑에 sfp, return이 있기에 8바이트를 더해야 ‘A’ 위치)
![](44adcc8cfb.png)
ebp-0x18 = 0xffffd608 주소부터 끝 바이트가 41(A), 42(B), 43(C), 44(D)으로 잘 담긴 것을 볼 수 있다.
이 값들을 callee에서 사용한다.
## callee 함수 에필로그
![in gdb](48477deeed.png)
함수의 반환값은 eax에 저장한다.
함수가 끝날때는 `add esp 0x20`으로 사용했던 지역변수 공간을 없애주고, 추가한 ebx 값과 ebp 값을 pop하여 레지스터에 저장한다.<br>남은 return address를 ret 명령어로 실행시켜 함수 호출 다음 코드의 주소로 이동한다.
원래는 x86/64 둘 다 leave, ret을 사용하는데, leave 명령어가 `mov esp ebp`로 esp의 위치를 ebp와 같이 위치시키고 pop ebp로 ebp를 레지스터에 저장한다.<br>그 다음 ret 명령어를 실행하면 다음 코드로 이동하는 방식이다.
하지만 pop ebx를 수행하기에 leave 명령어 쓰이지 않고 수행했다.
## caller cleanup
![](c0a9478d3c.png)
인자를 스택에 저장했기에 함수가 종료되면 caller가 인자 크기만큼 add하여 인자를 정리한다.
test() 함수가 리턴되어  현재 esp가 쌓은 인자 위에 있는 상태이기에, 스택에 넣은 인자만큼 esp에 더해 스택을 깔끔하게 정리한다.
# x64(System V)
## caller 호출 세팅
![logic](70767093d0.png)
![](4aee94fdfa.png)
64bit는 32bit와 다르게 레지스터에 인자 값을 저장한다.
rdi, rsi, rdx, rcx, r8, r9 순서로 6개까지 레지스터에 저장하며, 7개부터 32bit와 동일하게 오른쪽→왼쪽 순서로 스택에 저장한다.
## call func
![in gdb](0cce9349be.png)
x64도 마찬가지로 return address를 push한 것을 알 수 있다.
## callee 함수 프롤로그
![](97eb4bba35.png)
해당 코드도 `push rbp`, `mov rbp rsp`,로 caller의 rbp를 저장하고, callee의 rbp를 저장한다.
하지만 이 함수는 sub를 통해 변수 공간을 생성하지 않는다. 왜 그럴까?
### Redzone
레드존이라는 기능 때문이다. System V AMD64 ABI에서는 rsp아래 128바이트를 leaf 함수(아무것도 호출하지 않는 함수)가 마음껏 사용할 수 있는 기능이 있다.
이 기능을 사용하면 rsp를 움직이지 않고, sub 명령도 필요 없으며 간단하게 동작할 수 있다.
이 기능은 두 조건을 만족해야만 사용할 수 있는데,
- leaf 함수여야 한다.(아무 함수도 호출하면 안됨)
- 사용하는 지역 변수의 크기가 128바이트보다 작거나 같아야 한다.
위 조건을 만족하지 않는 경우(printf()와 같은 함수를 호출하거나, 사용하는 바이트의 크기가 129바이트 이상이거나, 16바이트 정렬을 할 경우) x86과 같이 sub rsp를 이용해 변수 공간을 만든다.
## callee 함수 에필로그
x64는 레지스터에 인자를 저장해 별도 정리는 필요없지만, 7개 이상시 넘는 인자 크기만큼 caller가 add하여 정리한다.
이번 코드에서는 sub rsp 계산을 하지 않고 rsp가 rbp 역할을 했기에 `mov rsp rbp`명령없이 `pop rbp`로 caller rbp를 가져오고 남은 return address로 돌아간다.
x64도 마찬가지로 기본적으로 leave, ret을 사용한다.
# x86(cdecl) vs x64(System V) 차이
<table header-row="true" header-column="true">
<colgroup>
<col width="140.6640625">
<col width="231.66666666666666">
<col width="231.66666666666666">
</colgroup>
<tr>
<td></td>
<td>x86(cdecl)</td>
<td>x64(System V)</td>
</tr>
<tr>
<td>인자 저장</td>
<td>스택</td>
<td>레지스터(7번째 이상 인자만 스택)</td>
</tr>
<tr>
<td>레드존</td>
<td>없음</td>
<td>있음</td>
</tr>
</table>
# Frame Pointer, Redzone
<table header-row="true" header-column="true">
<colgroup>
<col width="237">
<col width="237">
<col width="237">
</colgroup>
<tr>
<td></td>
<td>Redzone 있음</td>
<td>Redzone 없음</td>
</tr>
<tr>
<td>FP 있음</td>
<td>sub rsp N 없음, 접근 \[rbp-X\]</td>
<td>sub rsp N 있음, 접근 \[rbp-X\]</td>
</tr>
<tr>
<td>FP 없음</td>
<td>sub rsp N 없음, 접근 \[rsp-X\](음수)</td>
<td>sub rsp N 없음, 접근 \[rsp+X\](양수)</td>
</tr>
</table>
<empty-block/>
