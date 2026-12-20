"""Análise das transições de um vídeo de referência → analise.json.

Uso: python analisar.py video.mp4 [saida.json]
"""
import json
import os
import sys

from cortes import detectar_cortes
from movimento import quadros_em_volta, medir
from classificar import classificar

ANTES, DEPOIS = 5, 5


def analisar(caminho):
    fps, total, cortes = detectar_cortes(caminho)
    cortes = [c for c in cortes if c - ANTES >= 0 and c + DEPOIS <= total]
    janelas = quadros_em_volta(caminho, cortes, ANTES, DEPOIS)
    saida = []
    for c in cortes:
        if c not in janelas:
            continue
        pares, quadros = medir(janelas[c], ANTES)
        tipo, dur, conf, medidas = classificar(pares, quadros, fps, ANTES, janelas[c])
        saida.append({'tempo_s': round(c / fps, 3), 'tipo': tipo, 'duracao_ms': dur,
                      'confianca': conf, 'medidas': medidas})
    return {'video': os.path.basename(caminho), 'fps': round(fps, 3), 'cortes': saida}


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit('uso: python analisar.py video.mp4 [saida.json]')
    r = analisar(sys.argv[1])
    destino = sys.argv[2] if len(sys.argv) > 2 else 'analise.json'
    with open(destino, 'w', encoding='utf-8') as f:
        json.dump(r, f, ensure_ascii=False, indent=2)
    print(f'{len(r["cortes"])} cortes -> {destino}')
