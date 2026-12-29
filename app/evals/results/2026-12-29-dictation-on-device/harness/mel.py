import sys, numpy as np, soundfile as sf
from transformers import AutoProcessor
p=AutoProcessor.from_pretrained('CohereLabs/cohere-transcribe-2.0-nano', local_files_only=True)
fe=p.feature_extractor

if len(sys.argv)>3: fe.dither=0.0
a,_=sf.read(sys.argv[1],dtype='float32')
x=p.apply_transcription_request(a,language='en',transcript_mode='clean')
f=np.asarray(x['input_features'])[0]; print(f.shape, np.asarray(x['attention_mask']).sum(), {k:np.asarray(v).tolist() for k,v in x.items() if 'decoder' in k})
f.astype('<f4').tofile(sys.argv[2])
