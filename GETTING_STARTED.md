# Amazon Ergo Self Hosting 시작 가이드

Hugging Face에서 `Amazon-FMR/Ergo`를 받아 AWS GPU 인스턴스에서 직접 서빙하고, 웹 화면(Ergo Studio)으로 시험하기까지의 전 과정입니다.

> 이 문서의 명령과 수치는 2026-12-02에 us-east-1에서 실제로 수행하고 측정한 것입니다. 직접 실행하지 않은 부분은 그렇게 표시했습니다.

## 한눈에 보기

| 항목 | 값 |
|---|---|
| 모델 | Amazon Ergo: 1.1조 파라미터 mixture-of-experts, 토큰당 활성 55B, 컨텍스트 1M 토큰 |
| 받는 것 | `Amazon-FMR/Ergo` (MXFP4), 파일 77개, **626 GB** |
| 필요한 하드웨어 | GPU 메모리 합계 약 700 GiB 이상. 이 가이드는 Amazon EC2 `p5en.48xlarge` (H200 8장) 사용 |
| 서빙 | vLLM 공식 이미지 `vllm/vllm-openai:amazon-fmr-ergo` |
| 준비 시간 | 인스턴스 기동부터 첫 응답까지 약 22분 (다운로드 4분, 모델 로딩 7분 포함) |
| 속도 | 단일 요청 172~194 tok/s |
| 비용 | 스팟 약 $42/시간, 온디맨드 $63.30/시간 (us-east-1, 2026-12-02 기준) |

GPU 없이 모델만 써 보려면 [Amazon Bedrock으로 쓰기](#amazon-bedrock으로-쓰기)가 가장 빠릅니다. 같은 모델이고 GPU를 관리할 필요가 없습니다.

## 목차

먼저 [아키텍처](#아키텍처)로 전체 구성을 보고, 0번부터 9번까지 순서대로 따라 합니다.

| 단계 | 하는 일 |
|---|---|
| [0. 준비물](#0-준비물) | 계정 권한, dev box, 도구 확인 |
| [1. 모델 살펴보기](#1-모델-살펴보기) | 크기와 구성, 라이선스 확인, 받을 위치 결정 |
| [2. 하드웨어 고르기](#2-하드웨어-고르기) | 필요한 GPU 메모리와 인스턴스 가격 비교 |
| [3. GPU 인스턴스 띄우기](#3-gpu-인스턴스-띄우기) | 보안 그룹, SSH 키, 자동 종료 타이머와 함께 기동 |
| [4. 스토리지 준비하고 모델 받기](#4-스토리지-준비하고-모델-받기) | NVMe RAID0 구성, 가중치와 컨테이너 이미지 다운로드 |
| [5. vLLM으로 서빙하기](#5-vllm으로-서빙하기) | 컨테이너 실행, 준비 상태 확인 |
| [6. 동작 확인하기](#6-동작-확인하기) | 스모크 테스트, API 직접 호출 |
| [7. 노출 점검하기](#7-노출-점검하기) | API 문서와 포트 차단, API 키 인증, IAM 자격 증명 확인 |
| [8. Ergo Studio로 시험하기](#8-ergo-studio로-시험하기) | 웹 화면에서 대화, 에이전트, 벤치마크, 부하 테스트 |
| [9. 비용 확인하고 정리하기](#9-비용-확인하고-정리하기) | 비용 표, 자동 종료 시각 조정, 리소스 삭제 |

따라 하기와 별개로 찾아볼 내용입니다.

- [측정 결과](#측정-결과): 서버 준비 시간, 속도, 벤치마크, 에이전트, 부하 테스트
- [문제 해결](#문제-해결): 자주 만나는 오류와 해결 방법
- [Amazon Bedrock으로 쓰기](#amazon-bedrock으로-쓰기): GPU 없이 같은 모델 호출하기
- [참고 자료](#참고-자료): 모델 카드와 공식 레시피

## 아키텍처

[![Amazon Ergo Self Hosting 아키텍처](docs/ergo-architecture.png)](docs/ergo-architecture.png)

### 요청 경로

브라우저에서 모델까지 요청이 지나가는 길을 글로 옮기면 다음과 같습니다.

```text
브라우저
  → Amazon CloudFront → Application Load Balancer(ALB) (시크릿 헤더 없으면 403)
  → dev box: code-server :8888 (비밀번호 인증) → /proxy/8787/
  → Ergo Studio (Node.js, 127.0.0.1:8787, API 키 보관)
  → SSH 터널 (보안 그룹 간 22번만 허용)
  → GPU 박스: vLLM 컨테이너 127.0.0.1:8100 (GPU 0–3), 127.0.0.1:8101 (GPU 4–7)
```

모델 서버에는 공개 엔드포인트가 없습니다. 인터넷에서 닿는 곳은 기존 CloudFront 하나뿐이고, 그 뒤는 code-server 로그인으로 막혀 있습니다.

### dev box 앞단

dev box 앞단(CloudFront, ALB, code-server)은 이 가이드보다 먼저 있던 구성이라 만드는 방법은 다루지 않습니다. 비슷한 앞단을 새로 만든다면 다음을 지키세요.

- CloudFront와 ALB 사이를 HTTPS 오리진으로 둡니다.
- ALB 보안 그룹은 CloudFront 관리형 프리픽스 리스트만 허용합니다.

내부 ALB와 CloudFront VPC 오리진을 쓰면 ALB를 인터넷에 내놓지 않아도 됩니다.

### 그림 파일

| 파일 | 용도 |
|---|---|
| `docs/ergo-architecture.svg` | 그림 원본. 공식 AWS 아이콘으로 그렸고, 아이콘이 파일 안에 들어 있어 단독으로 열립니다. |
| `docs/ergo-architecture.drawio.svg` | 같은 구성을 담은 draw.io 편집용. GitHub에서 그림으로 보입니다. |
| `docs/ergo-architecture.drawio` | 같은 구성을 담은 draw.io 편집용. Ergo Studio의 '시작 가이드' 화면 위쪽에 있는 '아키텍처 다이어그램 내려받기 (.drawio)' 버튼으로도 내려받을 수 있습니다. |

draw.io로 편집하려면 편집용 파일 중 하나를 내려받아 [diagrams.net](https://app.diagrams.net)의 "기존 다이어그램 열기"로 엽니다.

## 0. 준비물

- **AWS 계정과 권한**
  - EC2 인스턴스, 보안 그룹, 키 페어를 만들 수 있어야 합니다.
  - AMI ID를 조회하려면 `ssm:GetParameter` 권한도 필요합니다.
  - P 계열 스팟(또는 온디맨드) vCPU 쿼터가 192 이상이어야 `p5en.48xlarge` 1대를 띄울 수 있습니다. 쿼터는 계정마다 다르니 Service Quotas에서 확인하세요.
- **dev box**: GPU 박스와 같은 VPC에 있고 SSH로 GPU 박스에 닿을 수 있는 Linux 머신 한 대. 이 가이드에서는 code-server가 떠 있는 EC2 인스턴스를 썼습니다. GPU는 필요 없습니다.
- **dev box의 도구**
  - Hugging Face CLI (`pip install -U huggingface_hub`)
  - AWS CLI
  - Node.js 18 이상 (Ergo Studio)
  - Python 3.11 (벤치마크 자가 점검용, 선택)
- **화면을 여는 방법**: Ergo Studio는 `127.0.0.1`에만 뜨므로 code-server의 프록시 경로나 SSH 포트 포워딩처럼 인증된 경로가 필요합니다.
- **비용**: GPU 인스턴스는 시간당 약 $42(스팟)~$63(온디맨드)입니다. 처음부터 자동 종료 타이머를 겁니다([3장](#3-gpu-인스턴스-띄우기)).

## 1. 모델 살펴보기

전체를 받기 전에 크기와 구성을 먼저 확인합니다.

### 파일 구성 미리보기

```bash
python3 -m pip install -U huggingface_hub
hf download Amazon-FMR/Ergo --dry-run
```

`--dry-run`은 파일 목록과 합계(626.1 GB)만 보여 줍니다.

설정 파일만 먼저 받으면 아키텍처와 양자화 방식을 읽을 수 있습니다.

```bash
hf download Amazon-FMR/Ergo --local-dir ./ergo --exclude "*.safetensors"
cat ./ergo/config.json      # architectures: ErgoForCausalLM, quant_method: mxfp4
```

같은 `--local-dir`로 다시 실행하면 이미 받은 파일은 건너뜁니다.

### 모델 특징

모델 카드와 `config.json`에서 확인한 사실입니다.

- 레이어는 64개이고(`config.json`), MoE 레이어마다 라우팅 전문가 256개 중 8개와 공유 전문가 1개를 사용합니다.
- 정밀도별 저장소는 MXFP4 626 GB(이 가이드), MXFP8 1.17 TB, BF16 2.22 TB입니다.
- 권장 샘플링은 `temperature` 1.0, `top_p` 0.99입니다.
- 텍스트 전용이고, 답하기 전에 항상 추론(reasoning)합니다.

### 라이선스

라이선스는 Amazon Ergo Open-Weights License입니다.

- 상업적 사용과 재배포가 가능하지만 이용 정책을 따라야 합니다.
- 재배포할 때는 라이선스를 함께 넣어야 합니다.
- 제3자에게 API나 호스팅 엔드포인트로 모델을 제공하는 Model as a Service 사업을 하면서 본인과 계열사의 총매출 합계가 연속 12개월 기준 2천만 달러를 넘으면, 그 서비스를 제공하기 전에 Amazon과 별도 서면 계약이 필요합니다. 사내 사용이나 자사 제품의 기능으로 쓰는 경우는 이 조건에서 제외됩니다.

> 이 요약은 법률 자문이 아닙니다. [라이선스 원문](https://huggingface.co/Amazon-FMR/Ergo/blob/main/LICENSE.md)을 직접 확인하세요.

### 받을 위치

모델을 실행할 머신의 로컬 NVMe에 바로 받는 것이 좋습니다. 같은 626 GB를 받는 데 걸린 시간이 이렇게 달랐습니다.

| 받은 곳 | 속도 | 걸린 시간 | 병목 |
|---|---|---|---|
| dev box (Amazon EBS gp3, 기본 125 MiB/s) | 약 125 MiB/s | 약 80분 | 디스크 쓰기 처리량 |
| GPU 박스 (NVMe 8개 RAID0) | 약 2.6 GB/s | 약 4분 | 없음 |

dev box는 NAT 게이트웨이를 거쳐 나가므로 받은 용량만큼 NAT 데이터 처리 요금도 붙습니다(GB당 $0.045 기준 626 GB에 약 $28, 요율은 추정).

## 2. 하드웨어 고르기

### 필요한 GPU 메모리

MoE는 토큰마다 전문가 일부만 계산하지만, 다음 토큰이 어떤 전문가를 쓸지 모르므로 가중치 전체가 GPU 메모리에 올라가 있어야 합니다. 필요한 메모리는 활성 55B가 아니라 626 GB 기준입니다.

### 인스턴스 후보

공식 레시피([vLLM](https://recipes.vllm.ai/Amazon-FMR/Ergo), [SGLang](https://docs.sglang.io/cookbook/autoregressive/Amazon/Ergo))가 안내하는 구성과, us-east-1에서 조회한 AWS 인스턴스입니다.

| 인스턴스 | GPU | GPU 메모리 합계 | 온디맨드 | 스팟 (조회 시점) |
|---|---|---|---|---|
| `p5en.48xlarge` | H200 8장 | 1,128 GiB | $63.30/h | 약 $41.5~41.8/h |
| `p6-b200.48xlarge` | B200 8장 | 1,432 GiB | $113.93/h | 약 $73.0/h |
| `p6-b300.48xlarge` | B300 8장 | 2,149 GiB | $142.42/h | 약 $65.0/h |

이 가이드는 `p5en.48xlarge`와 vLLM의 H200 프리셋(`h200_dep2_tp4`)을 썼습니다.

> **직접 실행하지 않은 것**
>
> - 나머지 두 인스턴스(`p6-b200.48xlarge`, `p6-b300.48xlarge`)는 직접 실행해 보지 않았습니다.
> - GPU 없이 실행해 보지는 않았습니다. `transformers` 5.25.0 패키지에 참조 구현(`models/ergo`)이 들어 있는 것까지만 확인했고, 가중치만 626 GB라 CPU로 실행하는 것은 실용적이지 않습니다.

## 3. GPU 인스턴스 띄우기

### 보안 원칙

vLLM은 OpenAI 호환 API 서버이고, 레시피 기본값은 `0.0.0.0` 바인딩에 API 문서가 켜져 있으며 API 키가 없습니다. 그대로 공개하면 안 됩니다. 이 가이드는 다음을 지킵니다.

- 모델 서버 앞에 공개 로드밸런서를 두지 않습니다.
- 보안 그룹 인바운드는 dev box 보안 그룹에서 오는 SSH(22) 하나만 엽니다.
- vLLM 포트는 `127.0.0.1`에만 게시하고 `--disable-fastapi-docs`와 `--api-key`를 씁니다.
- 인스턴스 프로파일을 붙이지 않습니다. 레시피가 `--privileged` 컨테이너를 요구하므로 IAM 자격 증명을 주지 않는 편이 안전합니다.
- IMDSv2를 강제합니다.
- 기동할 때 자동 종료 타이머를 겁니다. 세션이 끊겨도 과금이 멈춥니다.

### 기동 명령

> 아래는 실제로 수행한 API 호출을 AWS CLI 형식으로 옮긴 것입니다. 실행은 API로 했고, 이 CLI 문장 자체를 돌려 보지는 않았습니다.

ID는 여러분 환경의 값으로 바꾸세요.

```bash
REGION=us-east-1
VPC_ID=vpc-xxxxxxxx          # dev box가 있는 VPC
DEV_SG=sg-xxxxxxxx           # dev box의 보안 그룹
SUBNET_ID=subnet-xxxxxxxx    # p5en을 제공하는 AZ의 퍼블릭 서브넷 (us-east-1은 1a, 1c)

# 딥러닝 AMI (NVIDIA 드라이버, Docker, nvidia-container-toolkit 포함)
AMI_ID=$(aws ssm get-parameter --region $REGION \
  --name /aws/service/deeplearning/ami/x86_64/base-oss-nvidia-driver-gpu-amazon-linux-2023/latest/ami-id \
  --query Parameter.Value --output text)

# 보안 그룹: dev box 보안 그룹에서 오는 SSH만 허용
GPU_SG=$(aws ec2 create-security-group --region $REGION --vpc-id $VPC_ID \
  --group-name ergo-vllm-smoke-sg --description "Ergo vLLM - SSH from dev box SG only" \
  --query GroupId --output text)
aws ec2 authorize-security-group-ingress --region $REGION --group-id $GPU_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=22,ToPort=22,UserIdGroupPairs=[{GroupId=$DEV_SG}]"

# 전용 SSH 키
ssh-keygen -q -t ed25519 -f ~/.ssh/ergo-gpu -N "" -C ergo-gpu-smoke
aws ec2 import-key-pair --region $REGION --key-name ergo-gpu-smoke \
  --public-key-material fileb://$HOME/.ssh/ergo-gpu.pub

# 자동 종료: 종료 동작이 terminate이므로 120분 뒤 인스턴스가 사라집니다
cat > /tmp/ergo-userdata.sh <<'EOF'
#!/bin/bash
shutdown -h +120 "ergo auto-terminate"
EOF

aws ec2 run-instances --region $REGION \
  --image-id $AMI_ID --instance-type p5en.48xlarge --count 1 \
  --key-name ergo-gpu-smoke --user-data file:///tmp/ergo-userdata.sh \
  --instance-initiated-shutdown-behavior terminate \
  --instance-market-options 'MarketType=spot,SpotOptions={SpotInstanceType=one-time,InstanceInterruptionBehavior=terminate}' \
  --network-interfaces "DeviceIndex=0,SubnetId=$SUBNET_ID,Groups=$GPU_SG,AssociatePublicIpAddress=true,DeleteOnTermination=true" \
  --metadata-options 'HttpTokens=required,HttpEndpoint=enabled,HttpPutResponseHopLimit=1' \
  --block-device-mappings 'DeviceName=/dev/xvda,Ebs={VolumeSize=200,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}' \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=ergo-vllm-smoke}]'
```

퍼블릭 서브넷을 쓴 이유는 다운로드가 NAT 게이트웨이를 거치지 않게 하기 위해서입니다. 공인 IP가 붙지만 인터넷에서 오는 인바운드 규칙이 없어 밖에서는 닿지 않습니다.

### 용량 부족 오류 대응

온디맨드는 us-east-1a와 1c 모두 `InsufficientInstanceCapacity`였고, 스팟은 바로 잡혔습니다.

- 이 오류는 쿼터 문제가 아니라 그 AZ의 물리 용량 문제입니다. 쿼터 증설을 요청하지 말고 AZ나 구매 옵션을 바꿔 다시 시도하세요.
- 스팟은 중간에 회수될 수 있으니 오래 써야 하면 Capacity Block을 검토하세요.

## 4. 스토리지 준비하고 모델 받기

GPU 박스에 접속해 로컬 NVMe 8개를 하나로 묶고, Docker와 Hugging Face 캐시를 그 위에 둡니다.

> 인스턴스 스토어는 인스턴스가 중지되거나 종료되면 사라집니다.

### NVMe RAID 구성

```bash
ssh -i ~/.ssh/ergo-gpu ec2-user@<GPU 박스 사설 IP>

sudo dnf install -y mdadm                      # 이 AMI에는 mdadm이 없습니다
DEVS=$(lsblk -dn -o NAME,TYPE | awk '$2=="disk" && $1!="nvme0n1" {print "/dev/"$1}')
sudo mdadm --create /dev/md0 --level=0 --force --run --raid-devices=8 $DEVS
sudo mkfs.xfs -q -f /dev/md0
sudo mkdir -p /data && sudo mount -o noatime /dev/md0 /data
sudo mkdir -p /data/hf /data/docker /data/logs
sudo chown ec2-user:ec2-user /data/hf /data/logs
```

### Docker 저장 위치 변경

`/etc/docker/daemon.json`에 `"data-root": "/data/docker"`를 추가하고(기존 `runtimes.nvidia` 항목은 그대로 둡니다) Docker를 재시작합니다.

```bash
sudo systemctl restart docker
```

### 모델과 이미지 다운로드

```bash
python3 -m pip install -U --user huggingface_hub

cd /data/logs
HF_HOME=/data/hf HF_XET_HIGH_PERFORMANCE=1 hf download Amazon-FMR/Ergo          # 626 GB, 약 4분
HF_HOME=/data/hf HF_XET_HIGH_PERFORMANCE=1 hf download Amazon-FMR/Ergo-dspark   # 추측 디코딩용 초안 모델, 6 GB
sudo docker pull vllm/vllm-openai:amazon-fmr-ergo                               # 25.7 GB
```

`--local-dir` 없이 받으면 Hugging Face 기본 캐시 구조로 저장되어 vLLM이 저장소 이름만으로 찾습니다.

## 5. vLLM으로 서빙하기

### 실행 명령

레시피의 H200 프리셋에 보안 옵션 세 가지를 더했습니다. 포트를 `127.0.0.1`에만 게시하고, API 문서를 끄고, API 키를 요구합니다.

```bash
umask 077
openssl rand -hex 24 > /data/logs/api_key

sudo docker run -d --name ergo --gpus all --privileged --ipc=host \
  -p 127.0.0.1:8100-8101:8100-8101 \
  -v /data/hf:/root/.cache/huggingface \
  -e VLLM_USE_RUST_FRONTEND=1 -e VLLM_ENGINE_READY_TIMEOUT_S=1800 \
  -e NCCL_CUMEM_ENABLE=1 -e VLLM_ALLREDUCE_USE_SYMM_MEM=0 \
  vllm/vllm-openai:amazon-fmr-ergo Amazon-FMR/Ergo \
  --max-model-len 1048576 \
  --override-generation-config '{"max_new_tokens": 131072}' \
  --enable-prefix-caching --async-scheduling --enable-expert-parallel --port 8100 \
  --tensor-parallel-size 4 --data-parallel-size 2 --data-parallel-size-local 2 \
  --data-parallel-multi-port-external-lb --moe-backend marlin --all2all-backend allgather_reducescatter \
  --attention-backend FLASHINFER --max-num-seqs 32 \
  --enable-auto-tool-choice --tool-call-parser ergo --tool-strict-level function --reasoning-parser ergo \
  --speculative-config '{"method":"dspark","model":"Amazon-FMR/Ergo-dspark","num_speculative_tokens":8,"attention_backend":"FLASH_ATTN","draft_sample_method":"probabilistic","rejection_sample_method":"block"}' \
  --draft-kv-pool \
  --disable-fastapi-docs --api-key "$(cat /data/logs/api_key)"
```

### 주요 옵션

| 옵션 | 뜻 |
|---|---|
| `--data-parallel-size 2`, `--tensor-parallel-size 4` | GPU 4장짜리 복제본 두 개를 만듭니다. 복제본마다 포트가 하나씩 열립니다(8100, 8101). |
| `--enable-expert-parallel` | 전문가 가중치를 8장 전체에 나눠 올립니다. GPU당 가중치가 87.1 GiB로, 626 GB를 8로 나눈 값보다 큰 이유는 어텐션 같은 공용 가중치가 복제본마다 따로 올라가기 때문입니다. |
| `--speculative-config` | 작은 초안 모델(Ergo-dspark)이 토큰을 미리 제안하고 본 모델이 검증해 속도를 올립니다. |
| `--reasoning-parser ergo` | 추론 과정을 답변과 분리해 `reasoning` 필드로 돌려줍니다. |

### 준비 상태 확인

컨테이너 시작부터 준비까지 6분 40초 걸렸습니다.

```bash
sudo docker logs -f ergo            # "OpenAI server is ready to accept requests"가 두 번 나오면 준비 완료
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8100/health   # 200
```

### 전체 플래그 목록

플래그 목록을 보려면 `--gpus all`을 붙여야 합니다. 없으면 `Failed to infer device type` 오류가 납니다.

```bash
sudo docker run --rm --gpus all --entrypoint vllm vllm/vllm-openai:amazon-fmr-ergo serve --help=all
```

## 6. 동작 확인하기

### 스모크 테스트

dev box에서 스모크 테스트를 GPU 박스로 보내 실행합니다.

```bash
ssh -i ~/.ssh/ergo-gpu ec2-user@<GPU 박스 사설 IP> 'bash -s' < smoke_test.sh
ssh -i ~/.ssh/ergo-gpu ec2-user@<GPU 박스 사설 IP> 'PROMPT="원하는 질문" bash -s' < smoke_test.sh
```

### API 직접 호출

직접 호출하려면 OpenAI 호환 API를 씁니다.

```bash
KEY=$(cat /data/logs/api_key)
curl -s http://127.0.0.1:8100/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"Amazon-FMR/Ergo","messages":[{"role":"user","content":"Hello"}],"max_tokens":8192}'
```

### 알아 둘 점

- **출력 토큰 한도를 넉넉히 주세요.** 추론 토큰이 `max_tokens`에 포함됩니다. 2048로 두었더니 중간 난이도 질문에서 추론이 한도를 다 써서 답변이 비어 돌아왔습니다(`finish_reason: length`). 8192 이상을 권합니다.
- **추론을 끄려면** 요청에 `"chat_template_kwargs": {"enable_thinking": false}`를 넣습니다. 간단한 질문에서 토큰과 시간을 아낄 수 있습니다.

## 7. 노출 점검하기

서버를 띄운 뒤 반드시 확인합니다.

### 점검 항목과 결과

실제 결과는 다음과 같았습니다.

| 확인 | 기대 | 결과 |
|---|---|---|
| GPU 박스에서 `/docs`, `/redoc`, `/openapi.json`, `/` (8100, 8101) | 404 | 모두 404 |
| GPU 박스에서 키 없이 `/v1/models` | 401 | 401 |
| GPU 박스에서 키와 함께 `/v1/models` | 200 | 200 |
| dev box에서 사설 IP의 80, 443, 8000, 8100, 8101 | 접속 불가 | 모두 시간 초과 |
| 인터넷 쪽에서 공인 IP의 22, 80, 443, 8000, 8100, 8101 | 접속 불가 | 모두 시간 초과 |
| 인스턴스 메타데이터의 IAM 자격 증명 | 없음 | 없음 (404) |

### GPU 박스에서 확인하는 명령

표의 GPU 박스 항목은 두 포트의 경로별 응답 코드를 한 번에 확인할 수 있습니다.

```bash
for port in 8100 8101; do for path in / /docs /redoc /openapi.json /v1/models; do
  printf '%s %-14s %s\n' $port $path "$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:$port$path)"
done; done
```

## 8. Ergo Studio로 시험하기

Ergo Studio는 dev box에서 도는 의존성 없는 Node.js 서버와 단일 페이지 화면입니다. GPU 박스로 SSH 터널을 직접 열고 관리하며, vLLM API 키는 서버 안에만 둡니다.

### 시작과 종료

```bash
cd ergo-studio
ERGO_GPU_HOST=<GPU 박스 사설 IP> ./start.sh   # 127.0.0.1:8787에서 시작, 로그는 .run/server.log
./stop.sh
```

| 환경 변수 | 기본값 | 설명 |
|---|---|---|
| `ERGO_GPU_HOST` | 없음 (반드시 지정) | GPU 박스의 사설 IP |
| `ERGO_SSH_KEY` | `~/.ssh/ergo-gpu` | SSH 키 |
| `PORT` | 8787 | Ergo Studio 포트 |

### 접속 방법

브라우저에서는 code-server의 프록시 경로로 엽니다. 끝의 슬래시까지 입력하세요.

```text
https://<code-server 주소>/proxy/8787/
```

- 서버는 `127.0.0.1`에만 바인딩하므로 dev box 밖에서는 code-server 로그인을 거쳐야만 접근할 수 있습니다.
- Ergo Studio 자체에는 로그인이 없어서, 같은 머신을 쓰는 다른 사용자는 접근할 수 있습니다. 혼자 쓰는 머신에서 쓰세요.
- code-server가 없다면 `ssh -L 8787:127.0.0.1:8787 <dev box>`로 포트를 넘겨서 열어도 됩니다.

### 화면 구성

| 화면 | 하는 일 |
|---|---|
| 대화 | 스트리밍 대화. 추론 과정과 답변을 나눠 보여 주고, 응답마다 tok/s, 첫 토큰 시간, 토큰 수를 기록합니다. 추론 끄기, 최대 토큰, 샘플링 값, 복제본 선택, 시스템 프롬프트를 바꿀 수 있습니다. |
| 에이전트 | Ergo가 `run_python` 도구로 코드를 쓰고 실행해 결과를 확인하며 작업을 끝냅니다. 단계별로 추론, 코드, 실행 결과가 타임라인에 쌓입니다. |
| 벤치마크 | 코딩 과제 8개를 풀게 하고 숨은 테스트로 채점합니다. 과제를 펼치면 제출 코드와 테스트별 결과가 보입니다. |
| 부하 테스트 | 같은 요청을 동시에 여러 개 보내 합계 처리량과 첫 토큰 시간을 잽니다. 1부터 32까지 차례로 돌려 확장성을 볼 수 있습니다. |
| 시작 가이드 | 이 문서입니다. |

상단의 GPU 레일은 H200 8장을 복제본별로 나눠 보여 줍니다. 칸의 높이는 메모리 사용량, 파란색 농도는 사용률입니다. 오른쪽에는 자동 종료까지 남은 시간이 표시됩니다.

### 모델이 쓴 코드의 실행 환경

에이전트와 벤치마크가 실행하는 코드는 dev box가 아니라 GPU 박스의 일회용 컨테이너에서 돕니다.

- 네트워크가 없습니다.
- 루트 파일시스템은 읽기 전용입니다.
- 비루트 사용자로 실행됩니다.
- CPU·메모리·프로세스 수와 20초 시간 제한이 걸려 있습니다.

GPU 박스에는 IAM 역할도 없습니다.

```bash
sudo docker run --rm -i --network none --memory 1g --cpus 2 --pids-limit 256 \
  --read-only --tmpfs /tmp:size=64m --user 65534:65534 python:3.12-slim timeout 20 python -I -
```

### 벤치마크 과제 수정

과제는 `ergo-studio/bench/tasks/<이름>/`에 파일 세 개로 있습니다.

| 파일 | 내용 |
|---|---|
| `prompt.md` | 모델에게 주는 문제 |
| `tests.py` | 숨은 테스트 |
| `reference.py` | 참조 답안 |

테스트를 고친 뒤에는 참조 답안이 전부 통과하고 빈 답안이 전부 실패하는지 확인하세요.

```bash
node ergo-studio/bench/selfcheck.js
```

## 9. 비용 확인하고 정리하기

### 비용

| 항목 | 금액 | 비고 |
|---|---|---|
| `p5en.48xlarge` 스팟 | 약 $42/시간 | 스팟 가격 이력 기준, 실제 청구액은 청구서에서 확인 |
| `p5en.48xlarge` 온디맨드 | $63.30/시간 | 조회 시점에 두 AZ 모두 용량 없음 |
| dev box로 626 GB 다운로드 | 약 $28 | NAT 게이트웨이 데이터 처리 요금 추정치 |
| GPU 박스로 다운로드 | 없음 | 퍼블릭 서브넷이라 NAT를 거치지 않음 |

### 자동 종료 시각 변경

자동 종료 시각을 확인하거나 바꾸려면 GPU 박스에서 실행합니다.

```bash
sudo shutdown --show
sudo shutdown -c && sudo shutdown -h +60     # 지금부터 60분 뒤로 다시 설정
```

### 리소스 삭제

끝났으면 정리합니다. 인스턴스 스토어의 가중치는 인스턴스와 함께 사라집니다.

```bash
aws ec2 terminate-instances --region $REGION --instance-ids <인스턴스 ID>
aws ec2 wait instance-terminated --region $REGION --instance-ids <인스턴스 ID>
aws ec2 delete-security-group --region $REGION --group-id $GPU_SG
aws ec2 delete-key-pair --region $REGION --key-name ergo-gpu-smoke
rm ~/.ssh/ergo-gpu ~/.ssh/ergo-gpu.pub
rm -rf ./ergo          # dev box에 받은 626 GB가 더 필요 없다면
```

## 측정 결과

아래는 2026-12-02에 이 구성에서 한 번씩 측정한 값입니다. `temperature` 1.0으로 생성하므로 다시 실행하면 토큰 수와 시간이 달라집니다.

### 서버 준비

| 항목 | 값 |
|---|---|
| 컨테이너 시작부터 준비 완료까지 | 6분 40초 (엔진 초기화 305초, 그중 그래프 캡처 137초) |
| GPU당 가중치 | 87.1 GiB |
| GPU당 KV 캐시 | 32.4 GiB (복제본당 약 202만 토큰, 1M 토큰 요청 1.93개 분량) |
| GPU 메모리 사용량 | 1,069 / 1,123 GiB (`nvidia-smi` 보고값의 합. [2장](#2-하드웨어-고르기) 표의 1,128 GiB는 인스턴스 사양 기준) |

### 단일 요청

| 요청 | 출력 토큰 (추론) | 소요 | 속도 |
|---|---|---|---|
| 피보나치 함수 작성 | 456 (344) | 2.35초 | 194 tok/s |
| LRU 캐시 클래스와 유닛테스트, 한국어 설명 | 4,294 (3,136) | 25.0초 | 172 tok/s |

- LRU 캐시 답변의 코드를 그대로 실행했더니 함께 생성된 테스트 3개가 모두 통과했습니다.
- Ergo Studio에서 잰 첫 토큰 시간은 54~93ms였습니다.

### 코딩 벤치마크

과제 8개를 4개씩 동시에 실행했습니다. 8개 모두 통과했고, 숨은 테스트 60개 중 60개를 통과했습니다.

| 과제 | 난이도 | 테스트 | 출력 토큰 | tok/s | 소요 |
|---|---|---|---|---|---|
| 구간 병합 | 기본 | 6 / 6 | 749 | 132 | 5.8초 |
| 버그 수정: 이진 탐색 | 기본 | 6 / 6 | 306 | 185 | 1.8초 |
| 빈 회의 시간 찾기 | 중간 | 8 / 8 | 1,865 | 122 | 15.4초 |
| 토큰 버킷 속도 제한 | 중간 | 5 / 5 | 1,136 | 135 | 8.6초 |
| 최단 경로 | 중간 | 7 / 7 | 1,242 | 121 | 10.4초 |
| JSON 평탄화와 복원 | 어려움 | 9 / 9 | 9,560 | 125 | 76.4초 |
| SemVer 정렬 | 어려움 | 8 / 8 | 1,673 | 119 | 14.2초 |
| 수식 계산기 | 어려움 | 11 / 11 | 12,557 | 133 | 94.9초 |

> 이 과제들은 이 가이드를 위해 만든 작은 세트입니다. 모델이 제대로 서빙되고 있고 실용적인 코드를 쓴다는 것은 보여 주지만, 공개 벤치마크 점수와 비교할 수 있는 수치는 아닙니다. 한 번씩만 실행한 결과이기도 합니다.

### 에이전트

| 작업 | 단계 | 코드 실행 | 출력 토큰 | 소요 | 결과 |
|---|---|---|---|---|---|
| 10001번째 소수 찾고 교차 검증 | 2 | 1회 | 2,620 | 16.2초 | 104743 (시행 나눗셈과 체 두 방법이 일치) |
| 1~9로 100 만들기 전수 탐색 | 2 | 1회 | 3,962 | 18.4초 | 식 11개 (6,561가지 경우 전수 검사) |

두 답 모두 알려진 정답과 같습니다.

### 부하 테스트

요청당 최대 512 토큰, 추론 사용, 요청은 두 복제본에 번갈아 배정했습니다.

| 동시 요청 | 합계 tok/s | 요청당 tok/s | 첫 토큰 p50 | 첫 토큰 p95 | 소요 |
|---|---|---|---|---|---|
| 1 | 136 | 138 | 54ms | 54ms | 3.8초 |
| 2 | 217 | 131 | 94ms | 94ms | 4.7초 |
| 4 | 369 | 102 | 69ms | 69ms | 5.5초 |
| 8 | 611 | 86 | 76ms | 76ms | 6.7초 |
| 16 | 888 | 60 | 103ms | 103ms | 9.2초 |
| 32 | 1,399 | 49 | 126ms | 191ms | 11.7초 |

표를 읽을 때 알아 둘 점입니다.

- 동시 요청을 1에서 32로 늘리면 합계 처리량은 약 10배가 되고, 요청 하나의 속도는 138에서 49 tok/s로 내려갑니다.
- 동시 1건이 138 tok/s로, 위 단일 요청 측정(172~194 tok/s)보다 낮습니다. 프롬프트가 다르고 측정 방식도 다릅니다(부하 테스트는 스트리밍으로 첫 토큰 이후 구간을 잽니다). 차이의 원인은 따로 분석하지 않았습니다.
- 동시 1건과 2건의 첫 토큰 시간은 표본이 1~2개뿐입니다.

### 화면 캡처

![Ergo Studio 대화 화면: 접힌 추론 과정 아래에 코드 답변이 있고, 그 밑에 175 tok/s, 첫 토큰 92ms, 출력 461 토큰이 표시됨](docs/screen-chat.png)

![Ergo Studio 벤치마크 화면: 과제 8개 중 8개 통과, 테스트 60개 중 60개 통과, 평균 134 tok/s. 첫 과제를 펼쳐 제출 코드와 테스트별 결과를 보여 줌](docs/screen-bench.png)

![Ergo Studio 부하 테스트 화면: 동시 요청 1건 136 tok/s에서 32건 1,399 tok/s까지의 합계 처리량 표와 시간별 처리량 그래프](docs/screen-load.png)

## 문제 해결

| 증상 | 원인 | 해결 |
|---|---|---|
| `InsufficientInstanceCapacity` | 해당 AZ에 물리 용량 없음 | 다른 AZ, 스팟, 다른 인스턴스 유형으로 재시도. 쿼터 증설은 소용없음 |
| `mdadm: command not found` | 딥러닝 AMI에 미설치 | `sudo dnf install -y mdadm` |
| `vllm serve --help`가 `Failed to infer device type` | GPU 없이 컨테이너 실행 | `--gpus all` 추가 |
| 답변이 비어 있고 `finish_reason: length` | 추론이 출력 토큰 한도를 소진 | `max_tokens`를 8192 이상으로 |
| dev box 다운로드가 125 MiB/s에서 멈춤 | gp3 기본 처리량 | GPU 박스에서 받거나 볼륨 처리량을 올림 |
| Ergo Studio 상단에 연결 불가 표시 | 인스턴스 종료 또는 스팟 회수 | 인스턴스 상태 확인 후 다시 기동 |
| 화면이 로그인 페이지로 바뀜 | code-server 세션 만료 | 새로 고쳐 다시 로그인 |

## Amazon Bedrock으로 쓰기

같은 모델이 Bedrock에 `amazon.ergo-1.0`으로 올라와 있고, 교차 리전 추론 프로파일로 호출합니다.

> 작성 시점에 us-east-1에서 `us.amazon.ergo-1.0`과 `global.amazon.ergo-1.0` 프로파일이 활성 상태인 것까지 확인했고, 호출은 해 보지 않았습니다.

아래 코드는 [모델 카드](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html)의 예제입니다.

```python
import boto3

client = boto3.client("bedrock-runtime", region_name="us-east-1")
response = client.converse(
    modelId="global.amazon.ergo-1.0",
    messages=[{"role": "user", "content": [{"text": "Write a Python function that reverses a string."}]}],
)
print(response["output"]["message"]["content"])
```

요금은 글로벌 프로파일 기준 입력 100만 토큰당 $1.00, 출력 $3.00입니다. 시간당 과금이 없으므로 사용량이 적으면 GPU 인스턴스를 직접 띄우는 것보다 훨씬 쌉니다.

## 참고 자료

- 모델 카드: <https://huggingface.co/Amazon-FMR/Ergo>
- vLLM 레시피: <https://recipes.vllm.ai/Amazon-FMR/Ergo>
- SGLang 쿡북: <https://docs.sglang.io/cookbook/autoregressive/Amazon/Ergo>
- Bedrock 모델 카드: <https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html>
