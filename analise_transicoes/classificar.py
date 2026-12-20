"""Etapas 4 e 5: escolhe o tipo da transição (só da lista fixa) e a duração, pelas medidas.

Ordem: flash (brilho) → glitch (canais/ruído) → movimento (optical flow: zoom_in, zoom_out, whip_pan) → corte_seco.
Se duas leituras fortes brigam, um modelo de visão desempata (só se houver chave configurada). Sem certeza:
"desconhecido". A duração sai sempre das medidas, nunca do modelo de visão.
"""
import base64
import json
import math
import os
import urllib.request

import cv2

TIPOS = ['zoom_in', 'zoom_out', 'whip_pan', 'flash', 'glitch', 'corte_seco', 'desconhecido']

# limites
FLASH = 0.20        # pico de brilho acima (ou abaixo) das duas pontas da janela
CANAL = 0.15        # ganho de correlação das bordas vermelho×azul ao deslocar (a mais que a ponta do mesmo lado)
RUIDO = 2.2         # ruído fino x vezes o da ponta do mesmo lado
ZOOM_LADO = 0.18    # |log da escala| somada num lado (≈ 20%)
ZOOM_PAR = 0.03     # |log da escala| num par pra contar como quadro da transição
WHIP_LADO = 0.20    # deslocamento somado num lado (fração da largura/altura)
WHIP_PAR = 0.03
GIRO_LADO = 15.0    # graus somados: giro forte não está na lista → desconhecido
TROCA_BRILHO = 0.06  # par com brilho mudando mais que isso não entra no optical flow


def _lado(pares, lado):
    return [p for p in pares if p['lado'] == lado]


def classificar(pares, quadros, fps, antes=5, imagens=None):
    n = len(quadros)
    b = [q['brilho'] for q in quadros]
    medidas = dict(escala=1.0, rotacao=0.0, desloc_x=0.0, desloc_y=0.0, brilho=0.0, glitch=0.0)
    candidatos = {}   # tipo → (força relativa ao limite, quadros da transição)

    # flash: pico de brilho (branco) ou vale (preto) no meio, mais que as duas pontas
    claro = max(b) - max(b[0], b[-1])
    escuro = min(b[0], b[-1]) - min(b)
    pico = claro if claro >= escuro else -escuro
    medidas['brilho'] = round(pico, 3)
    if abs(pico) > FLASH:
        ref = max(b[0], b[-1]) if pico > 0 else min(b[0], b[-1])
        qs = [i for i in range(n) if abs(b[i] - ref) > 0.35 * abs(pico)]
        candidatos['flash'] = (abs(pico) / FLASH, qs)

    # glitch: canais separados ou ruído digital, comparando com a ponta do mesmo lado (quadro limpo)
    gl = []
    for i, q in enumerate(quadros):
        base = quadros[0] if i < antes else quadros[-1]
        c = (q['canal'] - base['canal']) / CANAL
        r = (q['ruido'] / max(base['ruido'], 0.5)) / RUIDO
        gl.append(max(c, r))
    medidas['glitch'] = round(max(gl), 2)
    if max(gl) > 1:
        candidatos['glitch'] = (max(gl), [i for i, g in enumerate(gl) if g > 1])

    # movimento: só pares sem troca de brilho e sem glitch (o flow erra nesses)
    limpo = [p for p in pares if p['lado'] != 'corte'
             and abs(b[p['i'] + 1] - b[p['i']]) < TROCA_BRILHO and gl[p['i']] <= 1 and gl[p['i'] + 1] <= 1]
    lados = {}
    for lado in ('antes', 'depois'):
        ps = _lado(limpo, lado)
        ls = sum(math.log(p['escala']) for p in ps)
        tx = sum(p['dx'] for p in ps)
        ty = sum(p['dy'] for p in ps)
        rot = sum(p['rotacao'] for p in ps)
        lados[lado] = dict(ls=ls, tx=tx, ty=ty, rot=rot, ps=ps)
    # o lado de antes manda (é onde a transição começa); se ele está parado, vale o de depois
    forte = 'antes' if max(abs(lados['antes']['ls']) / ZOOM_LADO, math.hypot(lados['antes']['tx'], lados['antes']['ty']) / WHIP_LADO) >= 1 else 'depois'
    L = lados[forte]
    medidas['escala'] = round(math.exp(L['ls']), 3)
    medidas['rotacao'] = round(L['rot'], 1)
    medidas['desloc_x'] = round(L['tx'], 3)
    medidas['desloc_y'] = round(L['ty'], 3)

    def quadros_ativos(teste):
        qs = set()
        for lado in ('antes', 'depois'):
            for p in lados[lado]['ps']:
                if teste(p):
                    qs.update((p['i'], p['i'] + 1))
        if any(i < antes for i in qs) and any(i >= antes for i in qs):
            qs.update((antes - 1, antes))
        return sorted(qs)

    z = abs(L['ls']) / ZOOM_LADO
    w = math.hypot(L['tx'], L['ty']) / WHIP_LADO
    if abs(L['rot']) > GIRO_LADO and abs(L['rot']) / GIRO_LADO > max(z, w):
        candidatos['desconhecido'] = (abs(L['rot']) / GIRO_LADO, quadros_ativos(lambda p: abs(p['rotacao']) > 2))
    elif z > 1 and z >= w:
        candidatos['zoom_in' if L['ls'] > 0 else 'zoom_out'] = (z, quadros_ativos(lambda p: abs(math.log(p['escala'])) > ZOOM_PAR))
    elif w > 1:
        candidatos['whip_pan'] = (w, quadros_ativos(lambda p: math.hypot(p['dx'], p['dy']) > WHIP_PAR))

    # escolha
    if not candidatos:
        maior = max(abs(pico) / FLASH, max(gl), z, w)
        return 'corte_seco', 0, round(max(0.5, min(0.99, 1 - 0.5 * maior)), 2), medidas
    ordem = sorted(candidatos.items(), key=lambda kv: -kv[1][0])
    tipo, (forca, qs) = ordem[0]
    if len(ordem) > 1 and ordem[1][1][0] > 0.7 * forca:
        escolha = desempatar(imagens, [t for t, _ in ordem[:2]])
        if escolha is None:
            return 'desconhecido', round(len(qs) / fps * 1000), 0.0, medidas
        tipo, (forca, qs) = escolha, candidatos[escolha]
        conf = 0.6
    else:
        conf = round(max(0.5, min(0.99, 0.5 + 0.25 * (forca - 1))), 2)
    if tipo == 'desconhecido':
        conf = 0.0
    return tipo, round(len(qs) / fps * 1000), conf, medidas


def desempatar(imagens, candidatos):
    """Modelo de visão (Claude) escolhe entre os candidatos. Só roda com ANTHROPIC_API_KEY no ambiente;
    sem chave devolve None (o corte fica "desconhecido"). Resposta fora dos candidatos também vira None."""
    chave = os.environ.get('ANTHROPIC_API_KEY')
    if not chave or not imagens:
        return None
    tira = cv2.hconcat([cv2.resize(q, (160, round(160 * q.shape[0] / q.shape[1]))) for q in imagens])
    ok, jpg = cv2.imencode('.jpg', tira, [cv2.IMWRITE_JPEG_QUALITY, 80])
    if not ok:
        return None
    corpo = {
        'model': os.environ.get('EDYX_VISAO_MODELO', 'claude-sonnet-5-5'),
        'max_tokens': 20,
        'messages': [{'role': 'user', 'content': [
            {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg',
                                         'data': base64.b64encode(jpg.tobytes()).decode()}},
            {'type': 'text', 'text': '10 quadros seguidos de um vídeo; o corte fica entre o 5º e o 6º. Qual transição é? '
                                     f'Responda só uma palavra entre: {", ".join(candidatos)}.'}]}],
    }
    req = urllib.request.Request('https://api.anthropic.com/v1/messages', data=json.dumps(corpo).encode(),
                                 headers={'x-api-key': chave, 'anthropic-version': '2023-06-01',
                                          'content-type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            txt = json.load(r)['content'][0]['text'].strip().lower()
    except Exception:
        return None
    return next((c for c in candidatos if c in txt), None)
