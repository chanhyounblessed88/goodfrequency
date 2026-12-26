# 명상 주파수 음향발생기

튜닝 포크, 싱잉볼, 청동 종소리 주파수(`40 ~ 1024 Hz`)를 별도 서버 없이 오프라인으로 생성하는 웹 앱(PWA)입니다.

## 바로 실행하기 (웹)

- **이용 주소**: https://chanhyounblessed88.github.io/goodfrequency/

별도 로그인이나 설치 없이 PC·스마트폰 브라우저에서 링크를 열면 바로 사용할 수 있습니다. 한 번 열어 두면 오프라인에서도 동작합니다.

## 스마트폰 앱처럼 설치하기 (오프라인 사용)

- **Android (Chrome)**: 주소 열기 → 하단 **앱으로 설치** 버튼 또는 우측 상단 `⋮` → **홈 화면에 추가**
- **iPhone (Safari)**: 주소 열기 → 하단 **공유(□↑)** 버튼 → **홈 화면에 추가**
- *200 Hz 이하 저주파는 이어폰이나 헤드폰으로 들으시는 것을 권장합니다.*

## 로컬 실행

```text
the main excecutor is "index.html" in the folder "dist"
thank you
```

소스 파일을 수정한 뒤 `python3 build_single_html.py`를 실행하면 `dist/` 폴더에 단일 HTML 기반 4파일 오프라인 PWA 패키지가 생성됩니다. `main` 브랜치에 푸시하면 GitHub Actions가 자동으로 `dist/`를 빌드하여 GitHub Pages에 배포합니다.
