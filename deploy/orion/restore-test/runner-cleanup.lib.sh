#!/usr/bin/env bash
# Limpieza VERIFICADA del ensayo Docker desechable (usada por run-docker-real.sh).
# Regla: «limpio» solo si CADA consulta y CADA borrado terminó con exit 0 y las
# consultas finales devuelven vacío. Una consulta imposible = NO VERIFICADO.
# Propiedad: únicamente recursos con la etiqueta com.orion.rt=<RUNID> (contenedores,
# volúmenes, redes e imágenes propias, incluidas las sin tag de reconstrucciones).
# Nunca prune global; la imagen base compartida (postgres:16-alpine) no se borra.
rt_docker(){ docker "$@"; }
rt_down(){ return 0; }   # el runner lo redefine con «compose down -v --remove-orphans»

rt_err(){ echo "  ERROR($2) $1"; CLEAN_ERRS=$((CLEAN_ERRS+1)); }
rt_list(){ # $1=c|v|n|i ; imprime IDs; devuelve el exit real de docker
  case "$1" in
    c) rt_docker ps -aq --filter "label=com.orion.rt=${RT_ID}";;
    v) rt_docker volume ls -q --filter "label=com.orion.rt=${RT_ID}";;
    n) rt_docker network ls -q --filter "label=com.orion.rt=${RT_ID}";;
    i) rt_docker image ls -aq --filter "label=com.orion.rt=${RT_ID}";;
  esac
}
rt_kind_name(){ case "$1" in c) echo contenedores;; v) echo volúmenes;; n) echo redes;; i) echo imágenes;; esac; }
rt_rm_kind(){ # $1=kind $2=id
  case "$1" in
    c) rt_docker rm -f -v "$2";; v) rt_docker volume rm "$2";;
    n) rt_docker network rm "$2";; i) rt_docker image rm -f "$2";;
  esac
}

# rt_cleanup <RUNID> → 0 solo si verificado. Deja en RT_RESIDUAL los IDs residuales/no verificados.
rt_cleanup(){
  RT_ID="$1"; CLEAN_ERRS=0; RT_RESIDUAL=""; RT_UNVERIFIED=""
  local o r k id ids
  if o="$(rt_down 2>&1)"; then :; else r=$?; rt_err "compose down: $o" "$r"; fi
  for k in c n v i; do   # orden de dependencia: contenedores, redes, volúmenes, imágenes
    if ids="$(rt_list "$k" 2>&1)"; then :; else r=$?; rt_err "listar $(rt_kind_name $k): $ids" "$r"; continue; fi
    for id in $ids; do
      if o="$(rt_rm_kind "$k" "$id" 2>&1)"; then :; else r=$?; rt_err "borrar $(rt_kind_name $k) $id: $o" "$r"; fi
    done
  done
  local summary=""
  for k in c v n i; do
    if ids="$(rt_list "$k" 2>&1)"; then
      local n; n="$(printf '%s' "$ids" | grep -c . || true)"
      summary="$summary $(rt_kind_name $k)=$n"
      [ "$n" = "0" ] || RT_RESIDUAL="$RT_RESIDUAL $(rt_kind_name $k):$(echo $ids | tr ' ' ',')"
    else
      r=$?; summary="$summary $(rt_kind_name $k)=NO_VERIFICADO"
      RT_UNVERIFIED="$RT_UNVERIFIED $(rt_kind_name $k)"; rt_err "verificar $(rt_kind_name $k): $ids" "$r"
    fi
  done
  echo "estado final:$summary (esperado 0 en todo)"
  if [ "$CLEAN_ERRS" = "0" ] && [ -z "$RT_RESIDUAL" ] && [ -z "$RT_UNVERIFIED" ]; then
    echo "limpieza verificada"; return 0
  fi
  echo "LIMPIEZA NO VERIFICADA (errores=$CLEAN_ERRS). Recursos de ESTA pasada (etiqueta com.orion.rt=${RT_ID}) a revisar a mano:"
  echo "  residuales:${RT_RESIDUAL:- ninguno confirmado}  no-verificados:${RT_UNVERIFIED:- ninguno}"
  echo "  recuperación: docker ps -a / volume ls / network ls / image ls -a --filter label=com.orion.rt=${RT_ID}"
  return 1
}
