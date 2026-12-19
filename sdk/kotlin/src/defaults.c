#include <jni.h>
#include "turn.h"

JNIEXPORT jlong JNICALL Java_dev_agentinside_Native_defaultSteps(JNIEnv *env, jobject owner) {
    return turn_default_steps();
}
