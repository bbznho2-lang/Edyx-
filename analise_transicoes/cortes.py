"""Etapa 1: acha os cortes do vídeo com o PySceneDetect e diz o quadro exato de cada um."""
import cv2
import numpy as np
from scenedetect import open_video, SceneManager
from scenedetect.detectors import ContentDetector


def detectar_cortes(caminho, limiar=27.0, juntar=8):
    """Devolve (fps, total de quadros, lista com o 1º quadro de cada cena nova).

    Cortes a menos de `juntar` quadros um do outro (flash, zoom, whip que o detector vê duas vezes) viram um só.
    """
    video = open_video(caminho)
    fps = float(video.frame_rate)
    sm = SceneManager()
    sm.add_detector(ContentDetector(threshold=limiar, min_scene_len=juntar))
    sm.detect_scenes(video, show_progress=False)
    cenas = sm.get_scene_list()
    total = int(video.duration.get_frames())
    quadros = [c[0].get_frames() for c in cenas[1:]]
    return fps, total, _ajustar(caminho, quadros)


def _ajustar(caminho, quadros, raio=4):
    """Em volta de cada corte achado, põe o corte onde a imagem mais muda de um quadro pro outro."""
    if not quadros:
        return []
    precisa = set()
    for q in quadros:
        precisa.update(range(max(0, q - raio - 1), q + raio + 1))
    cinza = {}
    cap = cv2.VideoCapture(caminho)
    n = 0
    ultimo = max(precisa)
    while n <= ultimo:
        ok, img = cap.read()
        if not ok:
            break
        if n in precisa:
            cinza[n] = cv2.resize(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (96, 54)).astype(np.float32)
        n += 1
    cap.release()
    saida = []
    for q in quadros:
        melhor, nota = q, -1.0
        for k in range(q - raio, q + raio + 1):
            if k - 1 in cinza and k in cinza:
                d = float(np.mean(np.abs(cinza[k] - cinza[k - 1])))
                if d > nota:
                    melhor, nota = k, d
        if not saida or melhor - saida[-1] > raio:
            saida.append(melhor)
    return saida
