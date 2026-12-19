#include "turn.h"
#include <jni.h>
#include <string.h>

JNIEXPORT jlong JNICALL Java_dev_agentinside_Native_defaultSteps(JNIEnv *env, jobject owner) {
    return turn_default_steps();
}

JNIEXPORT jlong JNICALL Java_dev_agentinside_Native_open(JNIEnv *env, jobject owner, jlong steps, jbyteArray json) {
    if (!json || steps < 0 || steps > UINT32_MAX) return 0;
    jbyte *bytes = (*env)->GetByteArrayElements(env, json, NULL);
    if (!bytes) return 0;
    TurnHandle *turn = turn_open((uint32_t)steps, (const char *)bytes, (*env)->GetArrayLength(env, json));
    (*env)->ReleaseByteArrayElements(env, json, bytes, JNI_ABORT);
    return (jlong)(intptr_t)turn;
}

JNIEXPORT jbyteArray JNICALL Java_dev_agentinside_Native_step(JNIEnv *env, jobject owner, jlong handle, jbyteArray json) {
    if (!json) return NULL;
    jbyte *bytes = (*env)->GetByteArrayElements(env, json, NULL);
    if (!bytes) return NULL;
    const char *reply = turn_step((TurnHandle *)(intptr_t)handle, (const char *)bytes,
                                  (*env)->GetArrayLength(env, json));
    (*env)->ReleaseByteArrayElements(env, json, bytes, JNI_ABORT);
    if (!reply) return NULL;
    size_t size = strlen(reply);
    if (size > INT32_MAX) return NULL;
    jbyteArray result = (*env)->NewByteArray(env, (jsize)size);
    if (result) (*env)->SetByteArrayRegion(env, result, 0, (jsize)size, (const jbyte *)reply);
    return result;
}

JNIEXPORT void JNICALL Java_dev_agentinside_Native_close(JNIEnv *env, jobject owner, jlong handle) {
    turn_close((TurnHandle *)(intptr_t)handle);
}
