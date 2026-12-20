"""Teste: gera clipes sintéticos com o FFmpeg (um por tipo) e confere se o módulo acerta o tipo.

Cada clipe = 2 s de uma imagem (fractal) + 2 s de outra (padrão de teste), com a transição no corte.
Uso: python teste_analise.py   (os clipes ficam numa pasta temporária)
"""
import os
import subprocess
import sys
import tempfile

from analisar import analisar

PASTA = os.path.join(tempfile.gettempdir(), 'edyx_teste_transicoes')
S = '640x360'
FPS = 30

# filtros de cada lado do corte (A = 60 quadros antes, B = 60 depois)
CENTRO = "x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2'"
CASOS = {
    'zoom_in': (  # A aproxima rápido nos 5 últimos quadros; B chega grande e assenta
        f"zoompan=z='if(gte(on,55),1+(on-54)*0.2,1)':{CENTRO}:d=1:s={S}:fps={FPS}",
        f"zoompan=z='if(lt(on,5),2-on*0.2,1)':{CENTRO}:d=1:s={S}:fps={FPS}"),
    'zoom_out': (  # A afasta (imagem encolhe) nos 5 últimos; B continua encolhendo até assentar
        f"zoompan=z='if(gte(on,55),1.8-(on-54)*0.16,1.8)':{CENTRO}:d=1:s={S}:fps={FPS}",
        f"zoompan=z='if(lt(on,5),1.5-on*0.1,1)':{CENTRO}:d=1:s={S}:fps={FPS}"),
    'whip_pan': (  # câmera corre pro lado com borrão nos 5 últimos; B chega correndo e para
        f"zoompan=z=1.6:x='if(gte(on,55),240+(on-54)*45,240)':y='ih/2-ih/zoom/2':d=1:s={S}:fps={FPS},"
        "gblur=sigma=5:sigmaV=0.01:enable='gte(n,55)'",
        f"zoompan=z=1.6:x='if(lt(on,5),15+on*45,240)':y='ih/2-ih/zoom/2':d=1:s={S}:fps={FPS},"
        "gblur=sigma=5:sigmaV=0.01:enable='lt(n,5)'"),
    'flash': (  # branco nos 3 últimos e nos 3 primeiros
        f"scale={S},fps={FPS},fade=t=out:st=1.9:d=0.1:color=white",
        f"scale={S},fps={FPS},fade=t=in:st=0:d=0.1:color=white"),
    'glitch': (  # canais separados + ruído digital em 2 quadros de cada lado
        f"scale={S},fps={FPS},rgbashift=rh=-22:bh=22:enable='gte(n,58)',noise=alls=70:allf=t:enable='gte(n,58)'",
        f"scale={S},fps={FPS},rgbashift=rh=22:bh=-22:enable='lt(n,2)',noise=alls=70:allf=t:enable='lt(n,2)'"),
    'corte_seco': (f"scale={S},fps={FPS}", f"scale={S},fps={FPS}"),
}


def ffmpeg(*args):
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *args], check=True)


def gerar():
    os.makedirs(PASTA, exist_ok=True)
    a = os.path.join(PASTA, 'a.png')
    b = os.path.join(PASTA, 'b.png')
    ffmpeg('-f', 'lavfi', '-i', 'mandelbrot=s=1280x720:start_scale=0.4:start_x=-0.7436:start_y=0.1318', '-frames:v', '1', a)
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=1280x720', '-frames:v', '1', b)
    clipes = {}
    for tipo, (fa, fb) in CASOS.items():
        out = os.path.join(PASTA, f'{tipo}.mp4')
        ffmpeg('-loop', '1', '-framerate', str(FPS), '-t', '2', '-i', a,
               '-loop', '1', '-framerate', str(FPS), '-t', '2', '-i', b,
               '-filter_complex', f'[0:v]{fa},trim=end_frame=60,setpts=N/{FPS}/TB[x];'
                                  f'[1:v]{fb},trim=end_frame=60,setpts=N/{FPS}/TB[y];[x][y]concat=n=2:v=1:a=0[v]',
               '-map', '[v]', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', str(FPS), out)
        clipes[tipo] = out
    return clipes


def main():
    clipes = gerar()
    linhas, certos = [], 0
    for tipo, caminho in clipes.items():
        r = analisar(caminho)
        perto = [c for c in r['cortes'] if abs(c['tempo_s'] - 2.0) < 0.25]
        achado = perto[0] if perto else None
        det = achado['tipo'] if achado else '(sem corte)'
        ok = det == tipo
        certos += ok
        extra = '' if not achado else (f"{achado['duracao_ms']} ms, conf {achado['confianca']}, "
                                       f"escala {achado['medidas']['escala']}, x {achado['medidas']['desloc_x']}, "
                                       f"brilho {achado['medidas']['brilho']}, glitch {achado['medidas']['glitch']}")
        linhas.append((tipo, det, 'ok' if ok else 'ERRO', extra, len(r['cortes'])))
    print(f"{'esperado':<12} {'detectado':<14} {'':<5} cortes  medidas")
    for t, d, ok, extra, n in linhas:
        print(f'{t:<12} {d:<14} {ok:<5} {n:<7} {extra}')
    print(f'\n{certos}/{len(linhas)} certos')
    sys.exit(0 if certos >= len(linhas) - 1 else 1)


if __name__ == '__main__':
    main()
