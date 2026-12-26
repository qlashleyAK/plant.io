FROM nodered/node-red:4.0.9-22

# Install Python + tinytuya for local Tuya sensor polling (e.g., 6-in-1 water quality meters)
USER root
RUN apk add --no-cache python3 py3-pip \
 && pip3 install --no-cache-dir --break-system-packages "tinytuya>=1.15,<2"
USER node-red

# Install only the Node-RED palettes used by flows.json
RUN npm install --no-audit --no-fund \
    node-red-contrib-phidget22 \
    node-red-node-smooth

# Seed image with default flows; entrypoint copies into /data/flows.json on first boot
COPY --chown=node-red:node-red flows.json /usr/src/node-red/default-flows.json
COPY --chown=node-red:node-red entrypoint.sh /usr/src/node-red/plantio-entrypoint.sh

USER root
RUN chmod 755 /usr/src/node-red/plantio-entrypoint.sh
USER node-red

ENTRYPOINT ["/usr/src/node-red/plantio-entrypoint.sh"]
