"""Etapas 2 e 3: pega os 10 quadros em volta de cada corte e mede o que acontece entre eles.

Movimento (escala, giro, deslocamento) = optical flow (Farneback do OpenCV) com uma transformação de semelhança
ajustada no campo de movimento. Brilho e canais de cor são medidos em cada quadro.
"""
import math
import cv2
import numpy as np

LARG = 320  # largura usada nas medidas


def quadros_em_volta(caminho, cortes, antes=5, depois=5):
    """{corte: [quadros BGR]} com `antes` quadros antes e `depois` a partir do corte (lendo o vídeo uma vez só)."""
    precisa = {}
    for c in cortes:
        for k in range(c - antes, c + depois):
            precisa.setdefault(k, []).append(c)
    saida = {c: {} for c in cortes}
    cap = cv2.VideoCapture(caminho)
    n = 0
    ultimo = max(precisa) if precisa else -1
    while n <= ultimo:
        ok, img = cap.read()
        if not ok:
            break
        if n in precisa:
            h = round(img.shape[0] * LARG / img.shape[1])
            p = cv2.resize(img, (LARG, h), interpolation=cv2.INTER_AREA)
            for c in precisa[n]:
                saida[c][n] = p
        n += 1
    cap.release()
    return {c: [q[k] for k in sorted(q)] for c, q in saida.items() if len(q) == antes + depois}


def movimento_par(a, b):
    """Escala, giro (graus) e deslocamento (fração da largura/altura) que levam o quadro a no b."""
    ga = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY)
    gb = cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)
    h, w = ga.shape
    # 1º: optical flow de pontos (Lucas-Kanade em pirâmide, aguenta movimento grande) + semelhança por RANSAC,
    # conferido nos dois sentidos (a→b→a volta no mesmo ponto)
    pts = cv2.goodFeaturesToTrack(ga, 400, 0.01, 6)
    if pts is not None and len(pts) >= 20:
        lk = dict(winSize=(31, 31), maxLevel=5, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 40, 0.01))
        nb, st, _ = cv2.calcOpticalFlowPyrLK(ga, gb, pts, None, **lk)
        na, st2, _ = cv2.calcOpticalFlowPyrLK(gb, ga, nb, None, **lk)
        bom = (st.ravel() == 1) & (st2.ravel() == 1) & (np.linalg.norm((na - pts).reshape(-1, 2), axis=1) < 1.0)
        if bom.sum() >= 15:
            c = np.array([w / 2, h / 2], np.float32)
            M, inl = cv2.estimateAffinePartial2D(pts[bom] - c, nb[bom] - c, method=cv2.RANSAC, ransacReprojThreshold=2.0)
            if M is not None and inl is not None and inl.sum() >= 12:
                s = math.hypot(M[0, 0], M[1, 0])
                return dict(escala=s, rotacao=math.degrees(math.atan2(M[1, 0], M[0, 0])),
                            dx=float(M[0, 2]) / w, dy=float(M[1, 2]) / h, erro=0.0)
    # 2º: optical flow denso (Farneback) com a semelhança ajustada nos pontos com textura
    flow =cv2.calcOpticalFlowFarneback(ga, gb, None, 0.5, 5, 25, 5, 7, 1.5, 0)
    h, w = ga.shape
    ys, xs = np.mgrid[8:h - 8:6, 8:w - 8:6]
    u = flow[ys, xs, 0].ravel()
    v = flow[ys, xs, 1].ravel()
    x = (xs - w / 2).ravel().astype(np.float64)
    y = (ys - h / 2).ravel().astype(np.float64)
    # textura: só pontos com borda (em área lisa o flow não diz nada)
    gx = cv2.Sobel(ga, cv2.CV_32F, 1, 0)
    gy = cv2.Sobel(ga, cv2.CV_32F, 0, 1)
    tex = np.hypot(gx, gy)[ys, xs].ravel()
    usar = tex > np.percentile(tex, 40)
    if usar.sum() < 30:
        return dict(escala=1.0, rotacao=0.0, dx=0.0, dy=0.0, erro=1.0)
    # u = A·x − B·y + tx ; v = B·x + A·y + ty  (A = s·cos − 1, B = s·sen)
    for _ in range(2):
        X, Y, U, V = x[usar], y[usar], u[usar], v[usar]
        M = np.zeros((2 * len(X), 4))
        M[0::2] = np.stack([X, -Y, np.ones_like(X), np.zeros_like(X)], 1)
        M[1::2] = np.stack([Y, X, np.zeros_like(X), np.ones_like(X)], 1)
        alvo = np.empty(2 * len(X))
        alvo[0::2], alvo[1::2] = U, V
        p, *_ = np.linalg.lstsq(M, alvo, rcond=None)
        res = np.hypot(*(M @ p - alvo).reshape(-1, 2).T)
        corte = max(1.0, 2.5 * float(np.median(res)))
        idx = np.flatnonzero(usar)
        usar = usar.copy()
        usar[idx[res > corte]] = False
        if usar.sum() < 30:
            break
    A, B, tx, ty = p
    s = math.hypot(1 + A, B)
    return dict(escala=s, rotacao=math.degrees(math.atan2(B, 1 + A)), dx=tx / w, dy=ty / h,
                erro=float(np.median(res)) / w)


def brilho(q):
    return float(cv2.cvtColor(q, cv2.COLOR_BGR2GRAY).mean()) / 255.0


def canais(q):
    """Quanto o vermelho está deslocado do azul (px na largura de 320) e o ruído fino da imagem."""
    b, _, r = cv2.split(q.astype(np.float32))
    # bordas de cada canal; com canais no lugar elas batem melhor sem deslocar. Ganho de correlação ao deslocar
    # = separação de canal (glitch/RGB split). Mede na horizontal e na vertical, até 24 px.
    def bordas(c, eixo):
        e = cv2.Sobel(c, cv2.CV_32F, 1 if eixo == 1 else 0, 0 if eixo == 1 else 1)
        e = np.abs(e)
        return e - e.mean()
    melhor = 0.0
    for eixo in (1, 0):
        er, eb = bordas(r, eixo), bordas(b, eixo)
        m = 26
        a = er[m:-m, m:-m]
        na = np.linalg.norm(a) + 1e-6
        corr = {}
        for k in range(-24, 25, 2):
            bb = np.roll(eb, k, axis=eixo)[m:-m, m:-m]
            corr[k] = float((a * bb).sum() / (na * (np.linalg.norm(bb) + 1e-6)))
        melhor = max(melhor, max(corr.values()) - corr[0])
    g = cv2.cvtColor(q, cv2.COLOR_BGR2GRAY)
    ruido = float(np.mean(np.abs(g.astype(np.float32) - cv2.medianBlur(g, 3).astype(np.float32))))
    return melhor, ruido


def medir(quadros, antes=5):
    """Todas as medidas da janela: um item por par de quadros seguidos e um por quadro."""
    pares = []
    for i in range(len(quadros) - 1):
        m = movimento_par(quadros[i], quadros[i + 1])
        m['lado'] = 'corte' if i == antes - 1 else ('antes' if i < antes - 1 else 'depois')
        m['i'] = i
        pares.append(m)
    por_quadro = []
    for q in quadros:
        sh, rd = canais(q)
        por_quadro.append(dict(brilho=brilho(q), canal=sh, ruido=rd))
    return pares, por_quadro
