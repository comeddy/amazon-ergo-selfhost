# Amazon Ergo Self Hosting 가이드

Hugging Face의 `Amazon-FMR/Ergo`(1.1조 파라미터 MoE, MXFP4 626 GB)를 AWS GPU 인스턴스에서 vLLM으로 직접 서빙하고, 웹 화면으로 시험한 과정과 결과물입니다. 2026-12-02에 us-east-1에서 실제로 수행했습니다.

개인이 실험한 기록이며 AWS 공식 문서가 아닙니다.

**전체 절차는 [GETTING_STARTED.md](GETTING_STARTED.md)에 있습니다.**

[![Amazon Ergo Self Hosting 아키텍처: 브라우저에서 Amazon CloudFront, Application Load Balancer, dev box의 code-server와 Ergo Studio, SSH 터널을 거쳐 GPU 인스턴스의 vLLM으로 가는 요청 경로](docs/ergo-architecture.png)](docs/ergo-architecture.svg)

## 들어 있는 것

| 경로 | 내용 |
|---|---|
| `GETTING_STARTED.md` | 다운로드, GPU 인스턴스 기동, vLLM 서빙, 노출 점검, 정리, 측정 결과까지의 가이드 |
| [`docs/ergo-architecture.svg`](docs/ergo-architecture.svg) | 공식 AWS 아이콘으로 그린 아키텍처 (아이콘 내장, 단독으로 열림). `.png`는 렌더링 결과 |
| [`docs/ergo-architecture.drawio.svg`](docs/ergo-architecture.drawio.svg) | 같은 구성을 담은 draw.io 편집용 그림. GitHub에서는 그림으로 보이고, 내려받아 diagrams.net에서 열면 편집됩니다 |
| `docs/ergo-architecture.drawio` | 위 파일과 내용이 같은 draw.io 원본 (XML). GitHub에서는 그림으로 보이지 않습니다 |
| `docs/screen-*.png` | Ergo Studio 화면 |
| `ergo-studio/` | 시험용 웹 화면. 의존성 없는 Node.js 서버와 단일 페이지 (대화, 에이전트, 벤치마크, 부하 테스트, 가이드) |
| `ergo-studio/bench/` | 자동 채점 코딩 과제 8개 (문제, 숨은 테스트, 참조 답안)와 채점 하네스 |
| `smoke_test.sh` | GPU 박스에서 실행하는 OpenAI 호환 API 스모크 테스트 |

모델 가중치는 저장소에 없습니다. `hf download Amazon-FMR/Ergo`로 받습니다.

draw.io로 그림을 고치려면 `docs/ergo-architecture.drawio.svg`를 내려받은 뒤 [diagrams.net](https://app.diagrams.net)에서 "기존 다이어그램 열기"로 그 파일을 고릅니다. 두 그림은 구성은 같고 모양만 다릅니다.

## 측정 요약

`p5en.48xlarge`(H200 8장) 스팟 1대, vLLM H200 프리셋 기준입니다. 한 번씩 측정한 값입니다.

| 항목 | 값 |
|---|---|
| 가중치 다운로드 (GPU 박스 NVMe) | 626 GB를 약 4분 |
| 컨테이너 시작부터 준비 완료까지 | 6분 40초 |
| 단일 요청 속도 | 172~194 tok/s |
| 동시 32건 합계 처리량 | 1,399 tok/s (첫 토큰 p95 191ms) |
| 코딩 벤치마크 | 8개 과제 통과, 숨은 테스트 60개 중 60개 통과 |

벤치마크 과제는 이 저장소용으로 만든 소규모 세트라 공개 벤치마크 점수와 비교할 수 없습니다.

## 빠른 실행

GPU 박스에서 vLLM이 떠 있고 dev box에서 SSH로 닿는 상태를 전제로 합니다(가이드 3~5장).

```bash
cd ergo-studio
ERGO_GPU_HOST=<GPU 박스 사설 IP> ERGO_SSH_KEY=~/.ssh/ergo-gpu ./start.sh
# 127.0.0.1:8787에서 시작. code-server라면 https://<주소>/proxy/8787/ 로 엽니다.
./stop.sh
```

벤치마크 테스트를 고쳤으면 `node ergo-studio/bench/selfcheck.js`로 참조 답안이 전부 통과하는지 확인합니다.

## 작업 기록 (2026-12-02, UTC)

| 시각 | 한 일 |
|---|---|
| 12:22 | dev box에서 `hf download` 시작. gp3 기본 처리량(125 MiB/s)에 묶여 약 80분 소요, 13:42 완료 후 무결성 확인 |
| 12:35 | `p5en.48xlarge` 기동. 온디맨드는 us-east-1a, 1c 모두 용량 부족이라 스팟으로 확보 |
| 12:37~12:49 | NVMe 8개 RAID0 구성, 가중치와 vLLM 이미지 다운로드 |
| 12:50~12:57 | vLLM 서빙 시작, 준비 완료. 스모크 테스트와 노출 점검 통과 |
| 13:30~13:50 | Ergo Studio 작성, 브라우저 자동 점검, 벤치마크와 부하 테스트 측정 |
| 14:10~14:20 | Ergo Studio 전용 Amazon CloudFront 배포를 시험한 뒤 삭제 |
| 14:39 | GPU 인스턴스 종료. 가동 약 2시간 4분 |

## 다시 띄울 때

- GPU 인스턴스는 종료했으므로 가이드 3장부터 다시 진행합니다. 가중치는 GPU 박스에서 다시 받는 편이 빠릅니다.
- 스팟 용량은 매번 다릅니다. 기동 직전에 `aws ec2 get-spot-placement-scores`로 AZ별 점수를 확인하세요. 종료 직후 조회에서는 `p5en.48xlarge` 1대 기준 us-east-1c가 7점, us-east-1a가 1점이었습니다.
- P 계열 스팟 쿼터는 계정마다 다릅니다. `p5en.48xlarge` 1대에 192 vCPU가 필요하니 Service Quotas에서 확인하세요.

## 주의

- vLLM 레시피 기본값은 `0.0.0.0` 바인딩에 API 문서가 켜져 있고 API 키가 없습니다. 가이드의 설정(localhost 게시, `--disable-fastapi-docs`, `--api-key`, 보안 그룹은 SSH만)을 그대로 따르세요.
- Ergo Studio에는 자체 로그인이 없습니다. `127.0.0.1`에만 바인딩하고 code-server 같은 인증된 프록시 뒤에서만 여세요.
- GPU 인스턴스는 시간당 약 $42(스팟)~$63(온디맨드)입니다. 기동할 때 자동 종료 타이머를 거는 방법이 가이드에 있습니다.

## 라이선스 관련

- 모델은 Amazon Ergo Open-Weights License를 따릅니다. 저장소에는 가중치가 없습니다.
- `ergo-studio/public/vendor/`의 marked(MIT), DOMPurify(Apache-2.0 또는 MPL-2.0), highlight.js(BSD-3-Clause)는 각 프로젝트의 라이선스를 따릅니다.
